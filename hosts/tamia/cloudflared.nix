# Connector of the remotely managed tunnel `tamia` (risu729/infra cloudflare/network-tunnel.tf).
# Cloudflare's own image rather than nixpkgs' package, which follows a release days or weeks
# later; Renovate moves the tag and digest to each release (docs/tamia.md).
{ config, lib, ... }:
{
  sops.secrets.cloudflared-token = {
    # The image runs as 65532:65532.
    uid = 65532;
    restartUnits = [ "podman-cloudflared.service" ];
  };

  virtualisation.oci-containers.containers.cloudflared = {
    image = "docker.io/cloudflare/cloudflared:2026.12.0@sha256:cfe98613e211b393c5dd7dfd7adc4d302a16d87d7601b5f193edf343cc1e0254";
    cmd = [
      "tunnel"
      # The image's build binds the metrics server (with /debug/pprof) to 0.0.0.0, which
      # with the host network is every address of tamia.
      "--metrics"
      "127.0.0.1:20241"
      "run"
      "--token-file"
      "/etc/cloudflared/token"
    ];
    volumes = [ "${config.sops.secrets.cloudflared-token.path}:/etc/cloudflared/token:ro" ];
    # The tunnel reaches SSH on 10.1.0.10 and Chrome on 127.0.0.1, and tamia-exit traffic
    # leaves from tamia.
    extraOptions = [ "--network=host" ];
  };

  # As the old unit: the module's Restart=on-failure with no delay can give up on a failed
  # image pull, and then the tunnel and SSH stay down until the daily reboot.
  # The module's TimeoutStartSec=0 would leave a stalled pull activating forever.
  systemd.services.podman-cloudflared.serviceConfig = {
    Restart = lib.mkForce "always";
    RestartSec = 5;
    TimeoutStartSec = lib.mkForce "10min";
  };
}
