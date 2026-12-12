# SSH arrives only over WARP through tunnel `tamia`, with short-lived certificates that
# Access for Infrastructure (target 10.1.0.10) signs with the account's CA. No
# browser-rendered SSH (owner, 2026-12-11 16:39 UTC (2026-12-12 01:39 JST)).
{ config, ... }:
{
  services.openssh = {
    enable = true;
    # Nothing on the LAN needs port 22; the tunnel connects from this host.
    openFirewall = false;
    # Certificates only: no key in a home directory becomes a login that skips Access.
    authorizedKeysInHomedir = false;
    settings = {
      PasswordAuthentication = false;
      KbdInteractiveAuthentication = false;
      PermitRootLogin = "no";
      TrustedUserCAKeys = "/etc/ssh/ca.pub";
    };
  };

  # Read 2026-12-10: the account's CA (GET /accounts/{account_id}/access/gateway_ca).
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
