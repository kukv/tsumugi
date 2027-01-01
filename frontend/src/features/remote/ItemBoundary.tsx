import { Component, type ReactNode } from "react";

type Props = {
  // 中身を作る元。これが替わったら、描き直してみる
  source: unknown;
  // 描けなかったときに代わりに出すもの
  fallback: ReactNode;
  children: ReactNode;
};

// 相手の会話の 1 項目を包む。描いている途中で投げても、その項目だけを差し替える。
// 相手の文字がログに出ないよう、受け止めたものはここでは何も書かない
export class ItemBoundary extends Component<Props, { source: unknown; failed: boolean }> {
  state = { source: this.props.source, failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps({ source }: Props, state: { source: unknown }) {
    return source === state.source ? null : { source, failed: false };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
