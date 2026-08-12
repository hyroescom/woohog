/**
 * AG Data for PostHog Frontend Event Tracker.
 *
 * Captures e-commerce events (Product Viewed, Cart Viewed, Checkout Started,
 * Product Clicked, Coupon Applied/Removed, etc.) and sends them to PostHog
 * via the JS SDK.
 *
 * @package AGDataForPostHog
 */
(function () {
	'use strict';

	/**
	 * Maximum number of attempts to wait for dependencies before giving up.
	 *
	 * @type {number}
	 */
	var MAX_POLL_ATTEMPTS = 50;

	/**
	 * Interval in milliseconds between dependency checks.
	 *
	 * @type {number}
	 */
	var POLL_INTERVAL_MS = 100;

	/**
	 * Read a cookie value by name.
	 *
	 * @param {string} name Cookie name.
	 * @return {string|null} Cookie value or null.
	 */
	function getCookie(name) {
		var match = document.cookie.match(new RegExp('(^| )' + name + '=([^;]+)'));
		return match ? decodeURIComponent(match[2]) : null;
	}

	/**
	 * Get common funnel properties for all client-side events.
	 *
	 * @return {Object} Common PostHog properties.
	 */
	function getCommonProps() {
		var config = window.aphaConfig || {};
		var props = window.aphaCommonProps || {};

		return {
			funnel_session_id: props.funnel_session_id || config.funnelSessionId || getCookie('apha_funnel_session_id') || '',
			funnel_key: props.funnel_key || config.funnelKey || 'book-funnel',
			source_host: props.source_host || config.sourceHost || window.location.host,
			source_page: window.location.pathname,
			host: window.location.host,
			$host: window.location.host,
			$pathname: window.location.pathname,
			$current_url: window.location.href,
			app_source: 'wordpress'
		};
	}

	/**
	 * Merge common funnel properties with event-specific properties.
	 *
	 * @param {Object} properties Event-specific properties.
	 * @return {Object} Merged properties.
	 */
	function mergeProperties(properties) {
		var merged = getCommonProps();
		var incoming = properties || {};

		for (var key in incoming) {
			if (incoming.hasOwnProperty(key)) {
				merged[key] = incoming[key];
			}
		}

		return merged;
	}

	/**
	 * Safely capture a PostHog event.
	 *
	 * @param {string} eventName  The event name.
	 * @param {Object} properties The event properties.
	 */
	function capture(eventName, properties) {
		if (window.posthog && typeof window.posthog.capture === 'function') {
			window.posthog.capture(eventName, mergeProperties(properties));
		}
	}

	/**
	 * Set a cookie with a 1-day expiry.
	 *
	 * @param {string} name  Cookie name.
	 * @param {string} value Cookie value.
	 */
	function setCookie(name, value) {
		var secure = window.location.protocol === 'https:' ? '; Secure' : '';
		document.cookie = name + '=' + encodeURIComponent(value) + '; path=/; SameSite=Lax; max-age=86400' + secure;
	}

	/**
	 * Get the WooCommerce cart hash from the cookie, or generate a fallback.
	 *
	 * @return {string} Cart identifier.
	 */
	function getCartId() {
		return getCookie('woocommerce_cart_hash') || getCookie('wp_woocommerce_session') || 'unknown';
	}

	/**
	 * Validate an email address.
	 *
	 * @param {string} value Raw input value.
	 * @return {boolean} True if the value looks like a valid email.
	 */
	function isValidEmail(value) {
		return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim());
	}

	/**
	 * Create a debounced version of a function.
	 *
	 * @param {Function} fn    The function to debounce.
	 * @param {number}   delay Delay in milliseconds.
	 * @return {Function} Debounced function.
	 */
	function debounce(fn, delay) {
		var timer;
		return function () {
			var args = arguments;
			clearTimeout(timer);
			timer = setTimeout(function () {
				fn.apply(null, args);
			}, delay);
		};
	}

	/**
	 * Perform a PostHog identify or setPersonProperties call.
	 *
	 * @param {string} email Validated email address.
	 * @param {string} name  Full name (may be empty string).
	 */
	function identifyFromForm(email, name) {
		if (!window.posthog) {
			return;
		}

		var props = {email: email};
		if (name) {
			props.name = name;
		}

		/*
		 * Logged-in visitors were already identified as wp_XX on page load. Calling
		 * identify() again with the email asks PostHog to merge an ID that is itself
		 * already identified — merge restrictions reject that, and the person splits
		 * silently: the browser moves to the email while server events stay on wp_XX.
		 * Set the properties on the existing person instead.
		 */
		if (window.aphaConfig && window.aphaConfig.isLoggedIn === '1') {
			if (typeof window.posthog.setPersonProperties === 'function') {
				window.posthog.setPersonProperties(props);
			}
			return;
		}

		window.posthog.identify(email, props);
	}

	/**
	 * Attempt to read a full name from fields near the given email input.
	 *
	 * @param {Element} emailInput The email input element.
	 * @return {string} Full name trimmed, or empty string.
	 */
	function getNameFromContext(emailInput) {
		var form = emailInput.form || emailInput.closest('form');

		// WooCommerce classic checkout.
		var firstName = document.getElementById('billing_first_name');
		var lastName = document.getElementById('billing_last_name');
		if (firstName || lastName) {
			return ((firstName ? firstName.value : '') + ' ' + (lastName ? lastName.value : '')).trim();
		}

		// WooCommerce block checkout.
		var blockCheckout = document.querySelector('.wc-block-checkout');
		if (blockCheckout) {
			var givenName = blockCheckout.querySelector('input[autocomplete="given-name"]');
			var familyName = blockCheckout.querySelector('input[autocomplete="family-name"]');
			if (givenName || familyName) {
				return ((givenName ? givenName.value : '') + ' ' + (familyName ? familyName.value : '')).trim();
			}
		}

		// Generic form: look for name inputs within the same form.
		if (form) {
			var inputs = form.querySelectorAll('input[type="text"]');
			var nameParts = [];
			for (var i = 0; i < inputs.length; i++) {
				var el = inputs[i];
				var attr = (el.name || '').toLowerCase() + (el.id || '').toLowerCase() + (el.autocomplete || '').toLowerCase();
				if (el !== emailInput && /\bname\b|first.name|last.name|given.name|family.name/.test(attr)) {
					if (el.value.trim()) {
						nameParts.push(el.value.trim());
					}
				}
			}
			return nameParts.join(' ').trim();
		}

		return '';
	}

	/**
	 * Initialize client-side form identification.
	 */
	function initFormIdentify() {
		if (!window.aphaConfig || window.aphaConfig.formIdentify !== '1') {
			return;
		}

		if (!window.posthog) {
			return;
		}

		// Respect consent mode.
		if (typeof window.posthog.has_opted_out_capturing === 'function' &&
			window.posthog.has_opted_out_capturing()) {
			return;
		}

		var identified = false;

		/**
		 * Factory returning a debounced blur handler for an email input.
		 *
		 * @param {Element} emailInput The email input element.
		 * @return {Function} Debounced handler.
		 */
		var makeHandler = function (emailInput) {
			return debounce(function () {
				if (identified) {
					return;
				}

				// Re-check consent at call time.
				if (typeof window.posthog.has_opted_out_capturing === 'function' &&
					window.posthog.has_opted_out_capturing()) {
					return;
				}

				var email = emailInput.value.trim();
				if (!isValidEmail(email)) {
					return;
				}

				var name = getNameFromContext(emailInput);
				identifyFromForm(email, name);
				identified = true;
			}, 100);
		};

		// WooCommerce classic checkout.
		var classicEmail = document.getElementById('billing_email');
		if (classicEmail && !classicEmail.dataset.aphaWatched) {
			classicEmail.dataset.aphaWatched = '1';
			classicEmail.addEventListener('blur', makeHandler(classicEmail));
		}

		// WooCommerce block checkout (async DOM).
		var blockContainer = document.querySelector('.wc-block-checkout');
		if (blockContainer) {
			var observer = new MutationObserver(function () {
				var emailInput = blockContainer.querySelector('input[autocomplete="email"], input[type="email"]');
				if (emailInput && !emailInput.dataset.aphaWatched) {
					emailInput.dataset.aphaWatched = '1';
					emailInput.addEventListener('blur', makeHandler(emailInput));
					observer.disconnect();
				}
			});
			observer.observe(blockContainer, {childList: true, subtree: true});
		}

		// Generic forms: capture-phase delegation (blur doesn't bubble).
		document.addEventListener('blur', function (e) {
			var target = e.target;
			if (target.tagName !== 'INPUT' || target.dataset.aphaWatched) {
				return;
			}

			var isEmail = target.type === 'email' ||
				/email/i.test(target.name || '') ||
				/email/i.test(target.id || '') ||
				/email/i.test(target.autocomplete || '');

			if (!isEmail) {
				return;
			}

			target.dataset.aphaWatched = '1';
			var handler = makeHandler(target);
			target.addEventListener('blur', handler);

			// Fire immediately since this blur already occurred.
			handler();
		}, true);

		// Catch form submissions — fires synchronously before AJAX handlers.
		document.addEventListener('submit', function (e) {
			if (identified) {
				return;
			}

			var form = e.target;
			if (!form || form.tagName !== 'FORM') {
				return;
			}

			var emailInput = form.querySelector('input[type="email"], input[name*="email"], input[id*="email"]');
			if (!emailInput) {
				return;
			}

			var email = emailInput.value.trim();
			if (!isValidEmail(email)) {
				return;
			}

			var name = getNameFromContext(emailInput);
			identifyFromForm(email, name);
			identified = true;
		}, true);

		// Autofill safety net — catches browser/programmatic fills without blur.
		document.addEventListener('input', function (e) {
			if (identified) {
				return;
			}

			var target = e.target;
			if (target.tagName !== 'INPUT') {
				return;
			}

			var isEmail = target.type === 'email' ||
				/email/i.test(target.name || '') ||
				/email/i.test(target.id || '');

			if (!isEmail) {
				return;
			}

			if (!target._aphaInputHandler) {
				target._aphaInputHandler = debounce(function () {
					if (identified) {
						return;
					}
					var email = target.value.trim();
					if (!isValidEmail(email)) {
						return;
					}
					var name = getNameFromContext(target);
					identifyFromForm(email, name);
					identified = true;
				}, 1500);
			}
			target._aphaInputHandler();
		}, true);
	}

	// Expose for consent re-entry via aphaOptIn().
	window.aphaInitFormIdentify = initFormIdentify;

	/**
	 * Initialize element visibility tracking.
	 *
	 * Uses IntersectionObserver to fire a PostHog event when elements
	 * with the CSS class `apha-track-view` become visible in the viewport.
	 */
	function initElementVisibility() {
		if (!window.aphaConfig || window.aphaConfig.elementVisibility !== '1') {
			return;
		}

		if (typeof IntersectionObserver === 'undefined') {
			return;
		}

		if (!window.posthog) {
			return;
		}

		// Respect consent mode.
		if (typeof window.posthog.has_opted_out_capturing === 'function' &&
			window.posthog.has_opted_out_capturing()) {
			return;
		}

		var pageLoadTime = Date.now();

		/**
		 * Build event properties for a visible element.
		 *
		 * @param {Element} el    The observed element.
		 * @return {Object} Event properties.
		 */
		function buildProps(el) {
			var allTracked = document.querySelectorAll('.apha-track-view');
			var position = 1;
			for (var i = 0; i < allTracked.length; i++) {
				if (allTracked[i] === el) {
					position = i + 1;
					break;
				}
			}

			var text = (el.innerText || '').trim();
			if (text.length > 150) {
				text = text.substring(0, 150);
			}

			var docHeight = document.documentElement.scrollHeight || 1;
			var rect = el.getBoundingClientRect();
			var elementTop = rect.top + (window.pageYOffset || document.documentElement.scrollTop);
			var viewportPercent = Math.round((elementTop / docHeight) * 100);

			return {
				element_tag: el.tagName,
				element_text: text,
				element_id: el.id || '',
				element_classes: el.className || '',
				element_position: position,
				viewport_percent: viewportPercent,
				time_on_page_sec: parseFloat(((Date.now() - pageLoadTime) / 1000).toFixed(1))
			};
		}

		/** @type {Object<string, IntersectionObserver>} Observers keyed by threshold. */
		var observers = {};

		/**
		 * Get or create an IntersectionObserver for the given threshold.
		 *
		 * @param {number} threshold Visibility threshold (0–1).
		 * @return {IntersectionObserver}
		 */
		function getObserver(threshold) {
			var key = String(threshold);
			if (observers[key]) {
				return observers[key];
			}

			observers[key] = new IntersectionObserver(function (entries) {
				for (var i = 0; i < entries.length; i++) {
					var entry = entries[i];
					if (!entry.isIntersecting) {
						continue;
					}

					var target = entry.target;
					observers[key].unobserve(target);

					var eventName = target.getAttribute('data-apha-event') || 'Element Viewed';
					var props = buildProps(target);
					capture(eventName, props);
				}
			}, {threshold: threshold});

			return observers[key];
		}

		/**
		 * Scan for new .apha-track-view elements and observe them.
		 */
		function scanElements() {
			var elements = document.querySelectorAll('.apha-track-view');
			for (var i = 0; i < elements.length; i++) {
				var el = elements[i];
				if (el.dataset.aphaVisibilityWatched) {
					continue;
				}
				el.dataset.aphaVisibilityWatched = '1';

				var thresholdAttr = el.getAttribute('data-apha-threshold');
				var threshold = thresholdAttr ? parseFloat(thresholdAttr) : 0.5;
				if (isNaN(threshold) || threshold < 0 || threshold > 1) {
					threshold = 0.5;
				}

				getObserver(threshold).observe(el);
			}
		}

		// Initial scan.
		scanElements();

		// Watch for dynamically added elements.
		if (typeof MutationObserver !== 'undefined') {
			var mutationObserver = new MutationObserver(function () {
				scanElements();
			});
			mutationObserver.observe(document.body, {childList: true, subtree: true});
		}
	}

	// Expose for consent re-entry via aphaOptIn().
	window.aphaInitElementVisibility = initElementVisibility;

	/**
	 * Build a human-readable variant label from a variation's attributes.
	 *
	 * @param {Object} attributes Variation attributes (e.g. {attribute_pa_color: "blue"}).
	 * @return {string} Human-readable label like "blue, large".
	 */
	function buildVariantLabel(attributes) {
		if (!attributes) {
			return '';
		}
		var parts = [];
		for (var key in attributes) {
			if (attributes.hasOwnProperty(key) && attributes[key]) {
				parts.push(attributes[key]);
			}
		}
		return parts.join(', ');
	}

	/**
	 * Initialize event tracking once dependencies are available.
	 *
	 * @param {Object} dataLayer The aphaDataLayer object.
	 */
	function initTracking(dataLayer) {
		var pageType = dataLayer.page_type;

		// --- Product Viewed ---
		if (pageType === 'product' && dataLayer.product) {
			capture('Product Viewed', dataLayer.product);

			// Listen for variation selection on variable product pages.
			if (dataLayer.variations && window.jQuery) {
				jQuery('.variations_form').on('found_variation', function (event, variation) {
					var variationProps = {};
					var i, len, v;

					// Copy base product properties.
					for (var key in dataLayer.product) {
						if (dataLayer.product.hasOwnProperty(key)) {
							variationProps[key] = dataLayer.product[key];
						}
					}

					// Find matching variation in our data layer for enrichment.
					if (dataLayer.variations) {
						for (i = 0, len = dataLayer.variations.length; i < len; i++) {
							v = dataLayer.variations[i];
							if (v.variation_id === variation.variation_id) {
								// Use human-readable variant label instead of numeric ID.
								variationProps.variant = v.variant || buildVariantLabel(v.attributes);
								variationProps.variation_id = v.variation_id;
								variationProps.price = v.price;
								variationProps.sku = v.sku;
								if (v.image_url) {
									variationProps.image_url = v.image_url;
								}
								break;
							}
						}
					}

					// Fallback: build label from variation event data.
					if (!variationProps.variant && variation.attributes) {
						variationProps.variant = buildVariantLabel(variation.attributes);
					}
					if (!variationProps.variation_id) {
						variationProps.variation_id = variation.variation_id;
					}
					if (variation.display_price !== undefined) {
						variationProps.price = variation.display_price;
					}
					if (variation.sku) {
						variationProps.sku = variation.sku;
					}
					if (variation.image && variation.image.url) {
						variationProps.image_url = variation.image.url;
					}

					capture('Product Viewed', variationProps);
				});
			}
		}

		// --- Product List Viewed ---
		if (pageType === 'product_list') {
			capture('Product List Viewed', {
				name: dataLayer.list_name,
				type: dataLayer.list_type,
				products: dataLayer.products || []
			});
		}

		// --- Product Clicked (on product list pages) ---
		if (pageType === 'product_list' && dataLayer.products) {
			var productLinks = document.querySelectorAll('.products .product a.woocommerce-LoopProduct-link, .products .product .woocommerce-loop-product__link');

			productLinks.forEach(function (link) {
				link.addEventListener('click', function () {
					var productEl = link.closest('.product');
					if (!productEl) {
						return;
					}

					var props = {
						list_name: dataLayer.list_name,
						list_type: dataLayer.list_type
					};

					// Try to find product data from the data layer by matching position.
					var allProducts = productEl.parentElement ? productEl.parentElement.querySelectorAll('.product') : [];
					var position = Array.prototype.indexOf.call(allProducts, productEl);

					if (position >= 0 && dataLayer.products[position]) {
						var p = dataLayer.products[position];
						props.product_id = p.product_id;
						props.name = p.name;
						props.price = p.price;
						props.sku = p.sku;
						props.category = p.category;
						props.position = position + 1;
					}

					capture('Product Clicked', props);
				});
			});
		}

		// --- Products Searched ---
		if (pageType === 'search') {
			capture('Products Searched', {
				query: dataLayer.query
			});
		}

		// --- Cart Viewed ---
		if (pageType === 'cart') {
			capture('Cart Viewed', {
				products: dataLayer.products || [],
				cart_total: dataLayer.cart_total,
				currency: dataLayer.currency
			});
		}

		// --- Checkout Started ---
		if (pageType === 'checkout') {
			// Store checkout path for server-side Order Completed attribution.
			setCookie('apha_checkout_path', window.location.pathname);

			// Generate a unique order group ID for this checkout session.
			// Links the main order with any upsell orders in analytics.
			// Only set if not already present (survives page refresh).
			if (!getCookie('apha_order_group_id')) {
				var groupId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
					? crypto.randomUUID()
					: Date.now().toString(36) + Math.random().toString(36).substring(2);
				setCookie('apha_order_group_id', 'og_' + groupId);
			}

			// Store PostHog session ID so the server-side event links to this session.
			if (window.posthog && typeof window.posthog.onSessionId === 'function') {
				window.posthog.onSessionId(function (sessionId) {
					if (sessionId) {
						setCookie('apha_session_id', sessionId);
					}
				});
			}

			capture('Checkout Started', {
				products: dataLayer.products || [],
				total: dataLayer.total,
				subtotal: dataLayer.subtotal,
				shipping: dataLayer.shipping,
				tax: dataLayer.tax,
				coupon: dataLayer.coupon,
				currency: dataLayer.currency
			});
		}

		// Product Added has no client-side handler: it is captured server-side on
		// the woocommerce_add_to_cart hook, which sees every add — AJAX and
		// form-posted alike. Capturing it here too would double-count AJAX adds.

		// --- Coupons (Classic WooCommerce) ---
		if (window.jQuery) {
			// --- Coupon Applied ---
			jQuery(document.body).on('applied_coupon', function (e, couponCode) {
				capture('Coupon Applied', {
					coupon_code: couponCode || '',
					cart_id: getCartId()
				});
			});

			// --- Coupon Removed ---
			jQuery(document.body).on('removed_coupon', function (e, couponCode) {
				capture('Coupon Removed', {
					coupon_code: couponCode || '',
					cart_id: getCartId()
				});
			});
		}

		// --- Product Removed (Classic WooCommerce) ---
		if (window.jQuery) {
			jQuery(document.body).on('removed_from_cart', function (e, fragments, cartHash, $button) {
				var props = {};

				if ($button && $button.length) {
					var productId = $button.data('product_id');
					if (productId) {
						props.product_id = parseInt(productId, 10);
					}

					var productName = $button.data('product_name');
					if (productName) {
						props.name = productName;
					}
				}

				props.cart_id = getCartId();
				capture('Product Removed', props);
			});
		}

		// --- Product Removed (Block-based Cart) ---
		document.body.addEventListener('wc-blocks_removed_from_cart', function (e) {
			var props = {
				cart_id: getCartId()
			};

			if (e.detail) {
				if (e.detail.productId) {
					props.product_id = e.detail.productId;
				}
				if (e.detail.quantity) {
					props.quantity = e.detail.quantity;
				}
			}

			capture('Product Removed', props);
		});

		// --- Payment Info Entered (checkout pages) ---
		if (pageType === 'checkout') {
			var paymentTracked = false;

			// Classic checkout: detect payment method radio change.
			if (window.jQuery) {
				jQuery(document.body).on('change', 'input[name="payment_method"]', function () {
					if (!paymentTracked) {
						paymentTracked = true;
						capture('Payment Info Entered', {
							payment_method: jQuery('input[name="payment_method"]:checked').val() || ''
						});
					}
				});
			}

			// Block checkout: detect interaction with payment area.
			var paymentArea = document.querySelector('.wc-block-components-payment-method-icons, .wc-block-checkout__payment-method');
			if (paymentArea) {
				paymentArea.addEventListener('click', function () {
					if (!paymentTracked) {
						paymentTracked = true;
						capture('Payment Info Entered', {});
					}
				});
			}
		}

		// --- Form Identification ---
		initFormIdentify();

		// --- Element Visibility Tracking ---
		initElementVisibility();
	}

	/**
	 * Poll for required dependencies and start tracking when ready.
	 */
	function waitForDependencies() {
		var attempts = 0;

		var interval = setInterval(function () {
			attempts++;

			if (window.aphaDataLayer && window.posthog) {
				clearInterval(interval);
				initTracking(window.aphaDataLayer);
				return;
			}

			if (attempts >= MAX_POLL_ATTEMPTS) {
				clearInterval(interval);
			}
		}, POLL_INTERVAL_MS);
	}

	// Start polling for dependencies.
	if (window.aphaDataLayer && window.posthog) {
		initTracking(window.aphaDataLayer);
	} else {
		waitForDependencies();
	}
})();
