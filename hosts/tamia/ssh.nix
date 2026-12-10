# SSH arrives only through tunnel `tamia` (localhost:22 and 10.1.0.10), with short-lived
# certificates from Cloudflare Access for Infrastructure.
{ config, ... }:
{
  services.openssh = {
    enable = true;
    # Nothing on the LAN needs port 22; the tunnel connects from this host.
    openFirewall = false;
    settings = {
      PasswordAuthentication = false;
      KbdInteractiveAuthentication = false;
      PermitRootLogin = "no";
      TrustedUserCAKeys = "/etc/ssh/ca.pub";
    };
  };

  # The account's SSH CA (GET /accounts/{account_id}/access/gateway_ca, read 2026-12-10).
  environment.etc."ssh/ca.pub".text = ''
    ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBMKiw4/s/eZQuKJDb45HIOcCVrH/YR5AimX2sypSQ8Xo+ZVD38jC1Eemqcytu/PdPVcIuwD3KWDqn98M5I75tMU= open-ssh-ca@cloudflareaccess.org
  '';

  users.mutableUsers = false;
  users.users.risu = {
    isNormalUser = true;
    extraGroups = [ "wheel" ];
    hashedPasswordFile = config.sops.secrets.risu-password.path;
  };
  sops.secrets.risu-password.neededForUsers = true;
}
