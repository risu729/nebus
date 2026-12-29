# tamia: one machine on home Wi-Fi that keeps tunnel `tamia` up and runs Chrome.
# Design: docs/adr/0002-tamia-on-nixos.md. Runbook: docs/tamia.md.
{
  imports = [
    ./hardware.nix
    ./disko.nix
    ./network.nix
    ./ssh.nix
    ./cloudflared.nix
    ./cloudflared-egress.nix
    ./cloudflared-egress-test.nix
    ./chrome.nix
    ./chrome-warp.nix
    ./maintenance.nix
  ];

  boot.loader.systemd-boot.enable = true;
  # The console must not give root through a kernel command line such as init=/bin/sh.
  boot.loader.systemd-boot.editor = false;
  # Do not turn on boot.loader.efi.canTouchEfiVariables: deployments then write malformed
  # boot entries, after which this machine resets (docs/tamia.md, "Firmware").

  sops.defaultSopsFile = ./secrets.yaml;
  # tamia's own post-quantum age identity (age1pq1…), put there by the install
  # (docs/tamia.md). The SSH host keys, which sops-nix would use by default, are
  # Ed25519 and RSA, so secrets.yaml would not stay post-quantum protected.
  sops.age.keyFile = "/var/lib/sops-nix/key.txt";
  sops.age.sshKeyPaths = [ ];
  sops.gnupg.sshKeyPaths = [ ];

  # comin pulls this repository and deploys nixosConfigurations.tamia; branch
  # testing-tamia is deployed with `switch-to-configuration test`.
  services.comin = {
    enable = true;
    remotes = [
      {
        name = "origin";
        url = "https://github.com/risu729/nebus.git";
      }
    ];
    repositorySubdir = "hosts/tamia";
    # Its metrics would otherwise listen on every address, 10.1.0.10 (reachable over
    # WARP) included.
    exporter.listen_address = "127.0.0.1";
  };
  # The module restarts it after 100 ms, so a crash loop would hit systemd's start limit
  # and leave tamia without deployments until the daily reboot.
  systemd.services.comin.serviceConfig.RestartSec = 5;

  nix.settings.experimental-features = [
    "nix-command"
    "flakes"
  ];

  system.stateVersion = "26.11";
}
