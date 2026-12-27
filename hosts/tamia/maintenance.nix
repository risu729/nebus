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

  # Reboot when the Wi-Fi firmware hangs: the link looks up to the system, so nothing else
  # notices (docs/tamia.md, "Wi-Fi hangs"). It takes both the driver's errors and a lost
  # network, so neither a router outage nor an error with the network up reboots.
  systemd.services.wifi-hang-reboot = {
    path = [ pkgs.iputils ];
    serviceConfig.Type = "oneshot";
    script = ''
      errors='rtw89_8852be .*: (no tx fwcmd resource|firmware failed to ack for|FW does not process h2c registers|mac init fail)'
      # Of this boot only (--dmesg). The driver can fall silent after a failed restart of
      # the chip, so the window is longer than the time to the first check.
      if [ -z "$(journalctl --dmesg --since=-20min --grep="$errors" --lines=1 --quiet)" ]; then
        exit 0
      fi
      for _ in {1..6}; do
        # systemd resolves _gateway to the default route's gateway.
        if ping -4 -c 1 -W 5 _gateway || ping -c 1 -W 5 1.1.1.1; then
          exit 0
        fi
        sleep 10
      done > /dev/null 2>&1
      echo 'The Wi-Fi firmware hangs and the network is unreachable: rebooting.'
      systemctl reboot
    '';
  };
  systemd.timers.wifi-hang-reboot = {
    wantedBy = [ "timers.target" ];
    timerConfig = {
      # If a reboot does not help, this leaves time between reboots to log in or for comin
      # to deploy a fix.
      OnBootSec = "15min";
      OnUnitInactiveSec = "1min";
      AccuracySec = "10s";
    };
  };

  # Reboot through the hardware watchdog if the system hangs.
  systemd.settings.Manager.RuntimeWatchdogSec = "1min";

  nix.gc = {
    automatic = true;
    options = "--delete-older-than 30d";
  };
}
