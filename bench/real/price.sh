#!/bin/bash
# Change what each shop asks for the item that was learned: price.sh up | down
P=${PREFIX:-shops}
[ "$1" = up ] && woo=30 ps=14.90 nop=4.80 || { woo=25; ps=11.90; nop=2.80; }
docker exec $P-woo-db mariadb -uroot -plocal woo -e "update wp_postmeta m join wp_posts p on p.ID = m.post_id set m.meta_value = '$woo' where p.post_title = 'Long Sleeve Tee' and m.meta_key in ('_price', '_regular_price')"
docker exec $P-ps-db mariadb -uroot -plocal ps -e "update ps_product_shop s join ps_product p using (id_product) join ps_product_lang l on l.id_product = p.id_product set s.price = $ps, p.price = $ps where l.name = 'Mug The best is yet to come'"
docker exec $P-nop-db mysql -uroot -plocal nop -e "update Product set Price = $nop where Name = 'Night Visions'" 2>/dev/null
docker restart $P-nop >/dev/null # It keeps prices in memory.
for _ in $(seq 30); do curl -fs -m 20 -o /dev/null http://127.0.0.1:${NOP_PORT:-4204}/night-visions && break; sleep 1; done
