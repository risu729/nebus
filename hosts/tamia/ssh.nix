# SSH arrives only through tunnel `tamia`, with short-lived certificates from Cloudflare
# Access: Access for Infrastructure (target 10.1.0.10) and the SSH application
# tamia.risunosu.com (localhost:22) each sign with their own CA.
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

  # Read 2026-12-10: the account's CA (GET /accounts/{account_id}/access/gateway_ca), then
  # application tamia's (GET /accounts/{account_id}/access/apps/{app_id}/ca).
  environment.etc."ssh/ca.pub".text = ''
    ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBMKiw4/s/eZQuKJDb45HIOcCVrH/YR5AimX2sypSQ8Xo+ZVD38jC1Eemqcytu/PdPVcIuwD3KWDqn98M5I75tMU= open-ssh-ca@cloudflareaccess.org
    ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBHjZdjEYBZUj5jreVMOwCB0/4uD3Wqxz6/7Ajp89rzV7CN2fnk9D2NNISx6Hj8FKwRs1Dpu5hrB6tpd7L/7n0FQ= open-ssh-ca@cloudflareaccess.org
  '';

  users.mutableUsers = false;
  users.users.risu = {
    isNormalUser = true;
    extraGroups = [ "wheel" ];
    hashedPasswordFile = config.sops.secrets.risu-password.path;
  };
  sops.secrets.risu-password.neededForUsers = true;
}
