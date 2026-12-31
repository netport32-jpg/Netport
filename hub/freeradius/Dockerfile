# NetPort hub RADIUS: FreeRADIUS 3.2 delegating every decision to the NetPort API (rlm_rest).
# Only the modules NetPort uses are enabled; the stock example sites are removed.
FROM freeradius/freeradius-server:3.2.7

RUN rm -f /etc/raddb/sites-enabled/* /etc/raddb/mods-enabled/* \
 && for m in always attr_filter chap mschap pap preprocess dynamic_clients; do \
      ln -s ../mods-available/$m /etc/raddb/mods-enabled/$m; \
    done

COPY dictionary /etc/raddb/dictionary
COPY mods/rest /etc/raddb/mods-enabled/rest
COPY clients.conf /etc/raddb/clients.conf
COPY sites/netport /etc/raddb/sites-enabled/netport
COPY sites/dynamic-clients /etc/raddb/sites-enabled/dynamic-clients

# Configuration comes from the environment (no secrets in the image):
#   NETPORT_API_URL      e.g. https://api.example.com
#   NETPORT_HUB_TOKEN    same value as the API's HUB_API_TOKEN
#   ROUTER_TUNNEL_CIDR   e.g. 10.64.0.0/16 (only tunnel sources may become clients)
EXPOSE 1812/udp 1813/udp
CMD ["radiusd", "-f", "-l", "stdout"]
