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
  # The first error of the Wi-Fi hang on 2026-12-27 was a failure to enter the driver's
  # deep power saving; maintenance.nix reboots if it hangs anyway (docs/tamia.md, "Wi-Fi
  # hangs"). The driver reads this when it starts, so a change needs a reboot.
  boot.extraModprobeConfig = "options rtw89_core disable_ps_mode=y";
  sops.secrets.wireless-conf = {
    owner = "wpa_supplicant";
    restartUnits = [ "wpa_supplicant.service" ];
  };

  # resolved's LLMNR listens on 5355 on every address and sends queries for
  # single-label names to the LAN; tamia needs neither (owner, 2026-12-11 16:27 UTC
  # (2026-12-12 01:27 JST)).
  services.resolved.settings.Resolve.LLMNR = false;
  # mDNS too: it listens on UDP 5353 on every address and answers on podman0, and
  # nothing on tamia uses `.local` names (owner, 2026-12-12 02:02 UTC (11:02 JST)).
  services.resolved.settings.Resolve.MulticastDNS = false;

  # Cloudflare's WARP route 10.1.0.10/32 and Access target `tamia` point at this address
  # (risu729/infra cloudflare/network-routing.tf and network-targets.tf).
  networking.interfaces.lo.ipv4.addresses = [
    {
      address = "10.1.0.10";
      prefixLength = 32;
    }
  ];
}
