# The way out of the chat bridges in the cluster (docs/matrix.md, "Way out through
# tamia"). Tunnel `tamia` reaches it on 127.0.0.1. configuration.nix does not import it yet:
# it starts with the bridges, after the owner's approval.
{ pkgs, ... }:
let
  # Slack alone. A service adds its names with its bridge.
  names = pkgs.writeText "matrix-relay-names" ''
    ^(.+\.)?slack\.com$
    ^.+\.slack-edge\.com$
  '';
in
{
  services.tinyproxy = {
    enable = true;
    settings = {
      Listen = "127.0.0.1";
      Port = 8888;
      # Only `CONNECT` to this port. Plain HTTP requests have no such limit, but reach only
      # the same names.
      ConnectPort = 443;
      Filter = names;
      FilterType = "ere";
      FilterDefaultDeny = true;
      # Seconds without data. A waiting LINE request takes about 110.
      Timeout = 600;
      # Refused names, but not each connection.
      LogLevel = "Notice";
    };
  };

  systemd.services.tinyproxy.serviceConfig = {
    # Not into the home network, not even if a name above resolves to an address there.
    # Loopback is for resolved and for the answers to cloudflared.
    IPAddressAllow = "localhost";
    IPAddressDeny = [
      "0.0.0.0/8"
      "10.0.0.0/8"
      "100.64.0.0/10"
      "169.254.0.0/16"
      "172.16.0.0/12"
      "192.168.0.0/16"
      "multicast"
      "255.255.255.255/32"
      "fc00::/7"
      "fe80::/10"
    ];
    CapabilityBoundingSet = "";
    LockPersonality = true;
    MemoryDenyWriteExecute = true;
    NoNewPrivileges = true;
    PrivateDevices = true;
    PrivateTmp = true;
    ProtectControlGroups = true;
    ProtectHome = true;
    ProtectKernelModules = true;
    ProtectKernelTunables = true;
    ProtectProc = "invisible";
    ProtectSystem = "strict";
    RestrictAddressFamilies = [
      "AF_INET"
      "AF_INET6"
      "AF_UNIX"
    ];
    RestrictNamespaces = true;
    SystemCallFilter = "@system-service";
    # The module restarts it only after a failure and gives up after a few.
    RestartSec = 5;
  };
}
