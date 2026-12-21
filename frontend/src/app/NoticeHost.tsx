import { useEffect } from "react";
import { Banner } from "../ui/Banner";
import { Button } from "../ui/Button";
import { clearNotice, useNotice } from "./notice";

const duration = 6000;

// 画面の下に通知を出し、しばらくしたら消す
export function NoticeHost() {
  const notice = useNotice();
  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(clearNotice, duration);
    return () => clearTimeout(timer);
  }, [notice]);
  return (
    // 読み上げの範囲は通知が無いときから置いておく(後から足した範囲は読み上げられない)
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-4 z-60 flex justify-center px-4">
      {notice && (
        <div className="pointer-events-auto w-full max-w-[360px]">
          <Banner
            onDismiss={clearNotice}
            action={
              notice.action && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    notice.action?.onAction();
                    clearNotice();
                  }}
                >
                  {notice.action.label}
                </Button>
              )
            }
          >
            {notice.message}
          </Banner>
        </div>
      )}
    </div>
  );
}
