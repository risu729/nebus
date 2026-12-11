# tamia: one machine on home Wi-Fi that keeps tunnel `tamia` up and runs Chrome.
# Design: docs/adr/0002-tamia-on-nixos.md. Runbook: docs/tamia.md.
{
  imports = [
    ./hardware.nix
    ./disko.nix
    ./network.nix
    ./ssh.nix
    ./cloudflared.nix
    ./chrome.nix
    ./maintenance.nix
  ];

  boot.loader.systemd-boot.enable = true;
  # Daily updates would otherwise fill the 1 GiB ESP with kernels (about 60 MB each).
  boot.loader.systemd-boot.configurationLimit = 10;
  boot.loader.efi.canTouchEfiVariables = true;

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
  };

  nix.settings.experimental-features = [
    "nix-command"
    "flakes"
  ];

  system.stateVersion = "26.11";
}
