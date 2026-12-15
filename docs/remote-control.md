# Remote Control

Continue any chat from your phone, or from a second computer, while the agent keeps running on your PC.

## Turn it on

- **Desktop app:** chat menu (click the chat title) → *Remote Control* → on. A QR code and the address appear.
- **Terminal:** `/remote-control` (or `/rc`). The chat moves to the LocalCoder server (started if needed) and a QR code is printed. The terminal starts a new chat; `lc --resume <id>` takes the old one back.

## Phone setup (once)

1. Phone and PC on the same network.
2. Scan the QR code with the phone camera.
3. The first time, Windows asks about the firewall: allow **private networks** only.
4. Optional: in the phone browser choose *Add to Home screen* for an app icon.

## Security

- The phone port (default 7422) only listens while at least one chat has Remote Control on.
- The link carries a random secret token, stored in `~/.localcoder/remote.json`. Without it the server refuses the connection.
- The desktop port (7421) only accepts connections from this computer.
- To lock out a phone, delete `remote.json`; a new token is created on the next start.

## Troubleshooting

- **A VPN is on:** allow *local network sharing* in the VPN app, or the phone cannot reach the PC. The Remote Control window warns when it sees a VPN adapter.
- **From anywhere:** with [Tailscale](https://tailscale.com) on both devices, the Tailscale address works outside your home network too.
- **Wrong address in the QR code:** the window lists all addresses of the PC; the home network one comes first.
