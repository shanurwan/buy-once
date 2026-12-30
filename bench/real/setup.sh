#!/bin/bash
# Three real shops in containers, reachable from this machine only: WooCommerce :4201, PrestaShop :4203, nopCommerce :4204.
# Each has its default theme (WooCommerce: Storefront) and checkout. Only the payment part takes any card, because the real ones need a merchant account.
# nopCommerce is 4.80 because version 5 no longer ships its own card form.
# Remove them with: bash bench/real/setup.sh down
set -euo pipefail
cd "$(dirname "$0")"
P=${PREFIX:-shops} WOO=${WOO_PORT:-4201} PS=${PS_PORT:-4203} NOP=${NOP_PORT:-4204}
if [ "${1:-}" = down ]; then docker rm -fv $P-woo $P-woo-db $P-ps $P-ps-db $P-nop $P-nop-db; docker network rm $P; exit; fi
until_ok() { for _ in $(seq 90); do "$@" >/dev/null 2>&1 && return; sleep 2; done; echo "gave up on: $*" >&2; exit 1; }
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT

docker network inspect $P >/dev/null 2>&1 || docker network create $P >/dev/null
for db in woo ps; do docker run -d --name $P-$db-db --network $P -e MARIADB_ROOT_PASSWORD=local -e MARIADB_DATABASE=$db mariadb:11 >/dev/null; done
docker run -d --name $P-nop-db --network $P -e MYSQL_ROOT_PASSWORD=local mysql:8.4 >/dev/null
curl -fsSL -o "$work/woo.zip" https://downloads.wordpress.org/plugin/woocommerce.latest-stable.zip &
curl -fsSL -o "$work/storefront.zip" https://downloads.wordpress.org/theme/storefront.latest-stable.zip &
curl -fsSL -o "$work/pe.tgz" https://github.com/PrestaShop/paymentexample/archive/refs/heads/master.tar.gz & wait
for db in woo ps; do until_ok docker exec $P-$db-db mariadb -uroot -plocal $db -e 'select 1'; done
until_ok docker exec $P-nop-db mysql -h127.0.0.1 -uroot -plocal -e 'select 1'

woocommerce() {
  local env=(-e WORDPRESS_DB_HOST=$P-woo-db -e WORDPRESS_DB_USER=root -e WORDPRESS_DB_PASSWORD=local -e WORDPRESS_DB_NAME=woo)
  docker run -d --name $P-woo --network $P -p 127.0.0.1:$WOO:80 "${env[@]}" wordpress:latest >/dev/null
  until_ok curl -fsL http://127.0.0.1:$WOO
  wp() { docker run --rm --user 33:33 --network $P --volumes-from $P-woo "${env[@]}" -e HOME=/tmp -e WP_CLI_PHP_ARGS=-dmemory_limit=768M wordpress:cli wp "$@"; }
  local www=$P-woo:/var/www/html
  docker cp "$work/woo.zip" $www/; docker cp "$work/storefront.zip" $www/; docker cp woocommerce/products.php $www/; docker cp woocommerce/test-card.php $www/wp-content/plugins/
  wp core install --url=http://127.0.0.1:$WOO --title="Harrow Goods" --admin_user=admin --admin_password=local-only --admin_email=admin@example.com --skip-email
  wp plugin install /var/www/html/woo.zip --activate; wp theme install /var/www/html/storefront.zip --activate
  wp eval-file /var/www/html/products.php
  # Last, because WooCommerce's own installation can switch it off again.
  wp plugin activate test-card; curl -fsL -o /dev/null http://127.0.0.1:$WOO; wp plugin is-active test-card
}
prestashop() {
  # The installer downloads a language pack, and leaves half a shop behind if that fails. Then start over.
  for try in 1 2 3; do
    docker rm -fv $P-ps >/dev/null 2>&1 || true
    docker exec $P-ps-db mariadb -uroot -plocal -e 'drop database if exists ps; create database ps'
    docker run -d --name $P-ps --network $P -p 127.0.0.1:$PS:80 -e DB_SERVER=$P-ps-db -e DB_NAME=ps -e DB_USER=root -e DB_PASSWD=local -e PS_INSTALL_AUTO=1 -e PS_DOMAIN=127.0.0.1:$PS -e PS_COUNTRY=US -e PS_LANGUAGE=en prestashop/prestashop:latest >/dev/null
    for _ in $(seq 90); do
      docker logs $P-ps 2>&1 | grep '^Errors process' && continue 2
      # The image removes its installer twice, and the second time it stops. It runs when it is started again.
      [ "$(docker inspect -f '{{.State.Running}}' $P-ps)" = true ] || docker start $P-ps >/dev/null
      curl -fsL -m 20 http://127.0.0.1:$PS 2>/dev/null | grep product >/dev/null && break 2; sleep 3
    done
  done
  curl -fsL -m 20 http://127.0.0.1:$PS | grep product >/dev/null || { echo 'PrestaShop did not install'; return 1; }
  # PrestaShop's own sample payment module shows a card form and stops there. Its order code is in the file, commented out.
  tar xzf "$work/pe.tgz" -C "$work"
  python3 prestashop.py "$work/paymentexample-master"
  docker cp "$work/paymentexample-master" $P-ps:/var/www/html/modules/paymentexample
  docker exec $P-ps chown -R www-data:www-data /var/www/html/modules/paymentexample /var/www/html/var
  # There is no mail server here, and PrestaShop waits half a minute for one. Its clock is set to Paris.
  docker exec $P-ps-db mariadb -uroot -plocal ps -e "update ps_configuration set value = 3 where name = 'PS_MAIL_METHOD'; update ps_configuration set value = 'UTC' where name = 'PS_TIMEZONE'; update ps_currency set active = 0, deleted = 1 where id_currency <> 1; update ps_currency set iso_code = 'USD', numeric_iso_code = 840 where id_currency = 1; update ps_currency_lang set name = 'US Dollar', symbol = '\$' where id_currency = 1"
  docker exec -u www-data $P-ps php -d memory_limit=1G bin/console prestashop:module install paymentexample
  # A marketing module that comes with it calls home when a customer is added, and waits half a minute when it can't.
  docker exec -u www-data $P-ps php -d memory_limit=1G bin/console prestashop:module uninstall klaviyopsautomation
  docker exec -u www-data $P-ps php -d memory_limit=1G bin/console cache:clear
}
nopcommerce() {
  docker run -d --name $P-nop --network $P -p 127.0.0.1:$NOP:80 nopcommerceteam/nopcommerce:4.80.9 >/dev/null
  local site=http://127.0.0.1:$NOP token
  until_ok curl -fsL $site/install
  token=$(curl -fsL -c "$work/jar" $site/install | grep -o 'name="__RequestVerificationToken"[^>]*value="[^"]*' | head -1 | sed 's/.*value="//')
  curl -fsS -b "$work/jar" -o /dev/null $site/install --data-urlencode "__RequestVerificationToken=$token" -d AdminEmail=admin@example.com -d AdminPassword=local-only-1 -d ConfirmPassword=local-only-1 -d Country=UM-en-US -d InstallSampleData=true -d DataProvider=2 -d ServerName=$P-nop-db -d DatabaseName=nop -d Username=root -d Password=local -d CreateDatabaseIfNotExists=true
  docker exec $P-nop-db mysql -uroot -plocal nop -e "update Setting set Value = 'Payments.Manual' where Name = 'paymentsettings.activepaymentmethodsystemnames'"
  docker restart $P-nop >/dev/null
  until_ok curl -fsL $site/night-visions
}
woocommerce > "$work/woo.log" 2>&1 & w=$!
prestashop > "$work/ps.log" 2>&1 & p=$!
nopcommerce > "$work/nop.log" 2>&1 & n=$!
wait $w || { tail -5 "$work/woo.log"; exit 1; }; wait $p || { tail -5 "$work/ps.log"; exit 1; }; wait $n || { tail -5 "$work/nop.log"; exit 1; }
echo "WooCommerce http://127.0.0.1:$WOO  PrestaShop http://127.0.0.1:$PS  nopCommerce http://127.0.0.1:$NOP"
