import qrcode from "qrcode-generator";
import { Copy, Loader2, ShieldAlert, Smartphone, Wifi } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { socket } from "./api";
import { profileLabel } from "./Composer";
import { copyText, fmtTokens, fmtWindow, Modal, Switch, useToast } from "./ui";

export function QrCode({ text, size = 200 }: { text: string; size?: number }) {
  const svg = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }, [text]);
  return <div className="qr" style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** Per-chat Remote Control, like Claude's: turn it on, scan the code, continue on the phone. */
export function RemoteModal({ session, onClose }: { session: any; onClose: () => void }) {
  const toast = useToast();
  const [on, setOn] = useState<boolean>(!!session.remote);
  const [state, setState] = useState<{ listening: boolean; urls: string[]; labels?: string[]; vpn?: string[]; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const apply = async (v: boolean) => {
    setBusy(true);
    try {
      const r: any = await socket.request({ t: "remote", sessionId: session.sessionId, on: v });
      setOn(v);
      setState(r);
    } catch (e: any) {
      toast(e.message, "error");
    }
    setBusy(false);
  };
  useEffect(() => {
    if (session.remote) void apply(true);
  }, []);
  const url = state?.urls?.[0];
  return (
    <Modal title="Remote Control" onClose={onClose} width={480}>
      <div className="remote">
        <div className="setting-row">
          <div>
            <div className="setting-label">Continue this chat on your phone</div>
            <div className="setting-desc">Your phone sees only the chats where Remote Control is on. Everything stays on your network; the model keeps running on this PC.</div>
          </div>
          {busy ? <Loader2 size={18} className="spin" /> : <Switch checked={on} onChange={apply} label="Remote Control" />}
        </div>
        {on && state && (
          <>
            {state.error && (
              <div className="callout error">
                <ShieldAlert size={16} /> {state.error}
              </div>
            )}
            {url ? (
              <div className="remote-qr">
                <QrCode text={url} size={196} />
                <ol className="steps">
                  <li>Connect the phone to the same Wi-Fi as this PC.</li>
                  <li>Open the camera and scan the code.</li>
                  <li>
                    If Windows asks about the firewall, allow <b>private networks</b>.
                  </li>
                </ol>
              </div>
            ) : (
              !state.error && (
                <div className="callout">
                  <Wifi size={16} /> Starting the network listener…
                </div>
              )
            )}
            {!!state.vpn?.length && (
              <div className="callout">
                <Wifi size={16} />
                <span>
                  {state.vpn.join(", ")} is on. A VPN can block your phone: allow <b>local network sharing</b> in its settings, or use the Tailscale address.
                </span>
              </div>
            )}
            {state.urls.length > 0 && (
              <div className="remote-urls">
                {state.urls.map((u, i) => (
                  <button
                    key={u}
                    className="url-row"
                    onClick={() => {
                      copyText(u);
                      toast("Link copied", "success");
                    }}
                  >
                    <span className="url-text">
                      {state.labels?.[i] && <span className="url-label">{state.labels[i]}</span>}
                      <span className="mono">{u.replace(/token=[^&]+/, "token=…")}</span>
                    </span>
                    <Copy size={14} />
                  </button>
                ))}
              </div>
            )}
            <p className="muted small">The link contains a secret key. Anyone on your network with the link can use the chats that have Remote Control on, so share it with nobody.</p>
          </>
        )}
        {!on && (
          <div className="remote-off">
            <Smartphone size={30} strokeWidth={1.4} />
            <span>Turn it on to get a QR code for your phone.</span>
          </div>
        )}
      </div>
    </Modal>
  );
}

export function SessionInfoModal({ session, cwd, ctx, onClose }: { session: any; cwd: string; ctx: { used: number; limit: number }; onClose: () => void }) {
  const toast = useToast();
  const copy = (v: string, what: string) => {
    copyText(v);
    toast(`${what} copied`, "success");
  };
  const user = (session.messages ?? []).filter((m: any) => m.role === "user" && m.turn !== undefined).length;
  const tools = (session.messages ?? []).reduce((n: number, m: any) => n + (m.tool_calls?.length ?? 0), 0);
  return (
    <Modal title="Session info" onClose={onClose} width={520}>
      <div className="info-grid">
        <span>Title</span>
        <b>{session.title || "Untitled"}</b>
        <span>Session ID</span>
        <b className="mono selectable with-copy">
          {session.sessionId}
          <button className="icon-btn tiny" onClick={() => copy(session.sessionId, "Session ID")}>
            <Copy size={13} />
          </button>
        </b>
        <span>Project</span>
        <b className="mono selectable">{cwd}</b>
        <span>Model</span>
        <b>Qwen4-35B-A3B · {profileLabel(session.profile)}</b>
        <span>Context</span>
        <b>
          {fmtTokens(ctx.used)} of {fmtWindow(ctx.limit)} tokens
        </b>
        <span>Messages</span>
        <b>
          {user} from you · {tools} tool calls
        </b>
        <span>Remote Control</span>
        <b>{session.remote ? "On" : "Off"}</b>
      </div>
      <div className="callout">
        <span>
          Resume it in the terminal with <code className="selectable">lc --resume {session.sessionId}</code>
          <button className="icon-btn tiny" onClick={() => copy(`lc --resume ${session.sessionId}`, "Command")}>
            <Copy size={13} />
          </button>
        </span>
      </div>
    </Modal>
  );
}
