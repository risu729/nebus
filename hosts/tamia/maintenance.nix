{ pkgs, ... }:
{
  time.timeZone = "Asia/Tokyo";

  # Reboot every night so that whatever went wrong clears by itself (owner, 2026-12-10
  # 02:21 UTC (11:21 JST)). It also drops a deployment from branch testing-tamia.
  systemd.services.daily-reboot = {
    startAt = "*-*-* 01:55:00";
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "${pkgs.systemd}/bin/systemctl reboot";
    };
  };

  # Reboot through the hardware watchdog if the system hangs.
  systemd.settings.Manager.RuntimeWatchdogSec = "1min";

  nix.gc = {
    automatic = true;
    options = "--delete-older-than 30d";
  };
}
