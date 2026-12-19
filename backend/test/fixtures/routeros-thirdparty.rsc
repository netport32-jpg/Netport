# 2026-12-16 10:00:00 by RouterOS 7.16.1
# software id = ABCD-EFGH
#
# model = C52iG-5HaxD2HaxD
# serial number = HFA0912345
/interface bridge add name=bridge-lan
/interface ovpn-client add connect-to=vpn.otherbilling.co.ke name=ovpn-out1 user=isp42
/interface wireguard peers add allowed-address=10.64.0.0/16 endpoint-address=hub.test.invalid interface=np-wg comment="np:wg:v1"
/ip pool add name=pppoe-pool ranges=10.10.0.2-10.10.255.254
/ip address add address=192.168.88.1/24 interface=bridge-lan network=192.168.88.0
/ip dhcp-server add address-pool=pppoe-pool interface=bridge-lan name=dhcp1
/ip hotspot profile add html-directory=flash/otherbilling name=hsprof1 use-radius=yes
/ip hotspot add interface=bridge-lan name=hotspot1 profile=hsprof1
/ip hotspot user add name=voucher1 password=x profile=default
/ip hotspot walled-garden add dst-host=*.otherbilling.co.ke
/ip hotspot walled-garden add dst-host=hub.test.invalid comment="np:wg"
/interface pppoe-server server add interface=bridge-lan service-name=isp
/ppp aaa set use-radius=yes
/ppp profile add local-address=10.10.0.1 name=10Mbps rate-limit=10M/10M remote-address=pppoe-pool
/ppp profile add name=Home5 rate-limit="2M/5M 4M/8M 1M/2M 30/30"
/ppp secret add comment="John Kamau 0712 345 678" name=john password=Pa\$\$w0rd profile=10Mbps service=pppoe
/ppp secret add comment="Block B, call 254722000111" name=mary password="sp ace\"q" profile=Home5 service=pppoe
/ppp secret add disabled=yes name=olduser password=old profile=Home5
/ppp secret add name=np-test password=x comment="np:test"
/radius add address=41.90.1.2 secret=s3cr3t service=ppp,hotspot
/radius add address=10.64.0.1 secret=ours service=ppp comment="np:radius:v1"
/ip pool add name=café-pool ranges=10.99.0.2-10.99.0.9 comment="Café — über"
/system identity set name=KasaraniCore
/system scheduler add interval=5m name=billing-sync on-event="/tool fetch url=\"https://api.otherbilling.co.ke/sync?id=42\" keep-result=no"
/system scheduler add interval=1d name=backup on-event="/system backup save"
/user add address=41.90.1.0/24 group=full name=billing
/user add group=read name=noc
