# Wi-Fi only: the wired port is used during installs. Both get addresses by DHCP.
{ config, ... }:
{
  networking.hostName = "tamia";
  networking.useNetworkd = true;

  # The whole network block (SSID and passphrase) comes from the encrypted secret, so
  # the home network's name stays out of this public repository.
  networking.wireless = {
    enable = true;
    extraConfigFiles = [ config.sops.secrets.wireless-conf.path ];
  };
  # nixpkgs' unit has no Restart=; on a Wi-Fi-only host an exit would mean offline until
  # the daily reboot.
  systemd.services.wpa_supplicant.serviceConfig = {
    Restart = "always";
    RestartSec = 5;
  };
  sops.secrets.wireless-conf = {
    owner = "wpa_supplicant";
    restartUnits = [ "wpa_supplicant.service" ];
  };

  # Cloudflare's WARP route 10.1.0.10/32 and Access target `tamia` point at this address
  # (risu729/infra cloudflare/network-routing.tf and network-targets.tf).
  networking.interfaces.lo.ipv4.addresses = [
    {
      address = "10.1.0.10";
      prefixLength = 32;
    }
  ];
}
