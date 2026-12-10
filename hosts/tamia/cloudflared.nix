# Connector of the remotely managed tunnel `tamia` (risu729/infra cloudflare/network-tunnel.tf).
# nixpkgs' services.cloudflared runs only locally managed tunnels, so this is a plain unit.
{ config, pkgs, ... }:
{
  sops.secrets.cloudflared-token.restartUnits = [ "cloudflared.service" ];

  systemd.services.cloudflared = {
    description = "Cloudflare Tunnel connector";
    wantedBy = [ "multi-user.target" ];
    wants = [ "network-online.target" ];
    after = [ "network-online.target" ];
    serviceConfig = {
      ExecStart = "${pkgs.cloudflared}/bin/cloudflared tunnel run --token-file %d/token";
      LoadCredential = "token:${config.sops.secrets.cloudflared-token.path}";
      DynamicUser = true;
      Restart = "always";
      RestartSec = 5;
    };
  };
}
