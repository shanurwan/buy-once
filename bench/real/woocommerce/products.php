<?php
// Some of WooCommerce's own sample products, US dollars, one flat rate, and the classic checkout page.
foreach (['Beanie' => 18, 'Belt' => 55, 'Cap' => 16, 'Hoodie with Zipper' => 45, 'Long Sleeve Tee' => 25, 'Polo' => 20, 'Sunglasses' => 90] as $name => $price) {
  $p = new WC_Product_Simple();
  $p->set_name($name);
  $p->set_regular_price((string) $price);
  $p->set_status('publish');
  $p->save();
}
foreach (['woocommerce_currency' => 'USD', 'woocommerce_default_country' => 'US:TX', 'woocommerce_coming_soon' => 'no', 'woocommerce_enable_guest_checkout' => 'yes'] as $k => $v) update_option($k, $v);
WC_Install::create_pages();
wp_update_post(['ID' => wc_get_page_id('checkout'), 'post_content' => '[woocommerce_checkout]']);
wp_update_post(['ID' => wc_get_page_id('cart'), 'post_content' => '[woocommerce_cart]']);
$zone = new WC_Shipping_Zone();
$zone->set_zone_name('US');
$zone->add_location('US', 'country');
$zone->save();
update_option('woocommerce_flat_rate_' . $zone->add_shipping_method('flat_rate') . '_settings', ['title' => 'Flat rate', 'tax_status' => 'none', 'cost' => '6.00']);
update_option('permalink_structure', '/%postname%/');
global $wp_rewrite;
$wp_rewrite->init();
$wp_rewrite->flush_rules(false);
file_put_contents(ABSPATH . '.htaccess', "RewriteEngine On\nRewriteBase /\nRewriteRule ^index\\.php$ - [L]\nRewriteCond %{REQUEST_FILENAME} !-f\nRewriteCond %{REQUEST_FILENAME} !-d\nRewriteRule . /index.php [L]\n");
