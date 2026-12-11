# A resident Chrome that the owner and agents use remotely, shown in a browser by Selkies.
# Reached only through the tunnel behind Cloudflare Access (docs/tamia.md).
{
  virtualisation.oci-containers.containers.chrome = {
    image = "ghcr.io/linuxserver/chrome:159.0.8154.58-1-ls144@sha256:7f77a48c60ec99712e795ca51ffa017409887eae089ae4f64b8a0535c7b58417";
    ports = [ "127.0.0.1:3000:3000" ];
    volumes = [ "/var/lib/chrome:/config" ];
    environment.TZ = "Asia/Tokyo";
    # linuxserver's documented size for sites such as YouTube.
    extraOptions = [ "--shm-size=1g" ];
  };

  systemd.tmpfiles.settings."10-chrome"."/var/lib/chrome".d.mode = "0700";

  # Podman's bridge turns on IP forwarding and its own rules accept new connections into
  # the container network, so a LAN host routing 10.88.0.0/16 via tamia would reach
  # Selkies (no login, a sudo terminal). Only connections from the containers or answers
  # pass; the 127.0.0.1:3000 publish is DNATed locally and does not cross FORWARD.
  networking.firewall.extraCommands = ''
    iptables -D FORWARD ! -i podman+ -o podman+ -m conntrack --ctstate NEW -j DROP 2>/dev/null || true
    iptables -I FORWARD ! -i podman+ -o podman+ -m conntrack --ctstate NEW -j DROP
  '';
  networking.firewall.extraStopCommands = ''
    iptables -D FORWARD ! -i podman+ -o podman+ -m conntrack --ctstate NEW -j DROP 2>/dev/null || true
  '';
}
