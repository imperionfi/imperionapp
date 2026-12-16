"use client";
import { Component, type ReactNode } from "react";

/** Wraps every section that renders chain or engine data, so one failing section never takes the page down. */
export class Boundary extends Component<{ children: ReactNode; label?: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed) {
      return (
        <div className="empty" role="alert">
          <span className="mono">Not shown</span>
          <p className="empty-t">{this.props.label ?? "This section"} could not be drawn.</p>
          <p>Something went wrong while drawing it. The rest of the page is unaffected.</p>
          <button className="cta" onClick={() => window.location.reload()}>Reload the page</button>
        </div>
      );
    }
    return this.props.children;
  }
}
