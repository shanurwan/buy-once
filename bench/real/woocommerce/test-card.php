<?php
/* Plugin Name: Test card
 * WooCommerce ships this card form, but every gateway that uses it needs a merchant account. This one takes any card. */
add_action('plugins_loaded', function () {
  class Test_Card extends WC_Payment_Gateway_CC {
    function __construct() { $this->id = 'testcard'; $this->method_title = 'Test card'; $this->title = 'Credit card'; $this->has_fields = true; $this->supports = ['products']; $this->enabled = 'yes'; }
    function field_name($name) { return ' name="' . esc_attr($this->id . '-' . $name) . '" '; }
    function validate_fields() {
      $ok = preg_match_all('/\d/', $_POST['testcard-card-number'] ?? '') >= 16 && !empty($_POST['testcard-card-cvc']);
      if (!$ok) wc_add_notice('Enter your card details.', 'error');
      return $ok;
    }
    function process_payment($id) {
      $order = wc_get_order($id);
      $order->payment_complete("test-$id");
      WC()->cart->empty_cart();
      return ['result' => 'success', 'redirect' => $this->get_return_url($order)];
    }
  }
  add_filter('woocommerce_payment_gateways', fn($gateways) => [...$gateways, 'Test_Card']);
}, 11);
