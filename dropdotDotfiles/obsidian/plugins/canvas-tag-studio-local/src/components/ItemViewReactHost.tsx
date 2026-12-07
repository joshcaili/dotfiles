import React, { useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * Owns the React root attached to an Obsidian ItemView container. ItemViews keep
 * their lifecycle responsibilities while React owns the contents of the view.
 */
export class ReactItemViewHost {
  private root: Root | null = null;

  constructor(private readonly containerEl: HTMLElement) {}

  render(content: React.ReactNode): void {
    if (!this.root) {
      this.containerEl.replaceChildren();
      this.root = createRoot(this.containerEl);
    }
    this.root.render(content);
  }

  unmount(): void {
    if (this.root) {
      this.root.unmount();
      this.root = null;
    }
    this.containerEl.replaceChildren();
  }
}

export type ImperativeHostMount = (hostEl: HTMLDivElement) => void | (() => void);

interface ImperativeHostProps {
  className?: string;
  mount: ImperativeHostMount;
  style?: React.CSSProperties;
}

/**
 * Gives imperative integrations (canvas, CodeMirror, media, etc.) a DOM island
 * that React creates and cleans up without taking ownership of its children.
 */
export function ImperativeHost({ className, mount, style }: ImperativeHostProps) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!hostRef.current) return;
    return mount(hostRef.current);
  }, [mount]);

  return <div ref={hostRef} className={className} style={style} />;
}
