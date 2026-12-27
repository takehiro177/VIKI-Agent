import { Component, type ReactNode } from "react";
import "../Recovery/Recovery.css";
import "./Shell.css";

export class AppErrorBoundary extends Component<
  { children: ReactNode; onError: (error: unknown) => void },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    // The launch cover owns recovery until it releases the app. After that it reports the error.
    this.props.onError(error);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="app-view" style={{ display: "flex", height: "100%" }}>
        <div className="recovery-view" role="alert" style={{ margin: "auto", textAlign: "center" }}>
          <h1 className="page-title" style={{ margin: 0 }}>
            Something went wrong
          </h1>
          <p>
            VIKI Agent hit an unexpected problem and had to stop drawing the window. Your chats and
            saved drafts are kept. Select Try again first: it also keeps code edits you haven't
            saved, and a reload drops them.
          </p>
          <button type="button" className="btn go" onClick={() => this.setState({ failed: false })}>
            Try again
          </button>{" "}
          <button type="button" className="btn alt" onClick={() => window.location.reload()}>
            Reload window
          </button>
        </div>
      </main>
    );
  }
}
