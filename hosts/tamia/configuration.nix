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
  boot.loader.efi.canTouchEfiVariables = true;

  sops.defaultSopsFile = ./secrets.yaml;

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
