import { useEffect, useState } from "react";
import type { DashboardBridge } from "../../../middleware/ipc/contract";
import { Button, Notice, Section, SectionHeader, StatusText } from "../../../shared/ui/primitives";

const signatureHelp =
  "영문·숫자·밑줄·마침표, 선택적으로 @와 끝의 🌹를 사용할 수 있어요.";

/** 설정 화면의 무테 섹션. 이 Mac에만 저장하는 표지 계정 서명. */
export function CoverPreferencesPanel({ bridge }: { bridge: DashboardBridge }) {
  const [signature, setSignature] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    bridge.coverPreferences
      ?.get()
      .then((value) => {
        if (live) {
          setSignature(value.signature);
          setLoaded(true);
        }
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [bridge]);
  if (!bridge.coverPreferences) return null;
  return (
    <Section divided className="settings-section">
      <SectionHeader
        title="표지 계정 서명"
        description="이 Mac의 표지 미리보기와 새 표지에 적용해요. 팔로우 마지막 장은 편집기에서 입력한 서명을 사용해요."
      />
      <form
        className="settings-form cover-signature-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setMessage("");
          setError("");
          try {
            const saved = await bridge.coverPreferences!.set({ signature });
            setSignature(saved.signature);
            setMessage("서명을 저장했어요. 새 미리보기를 만들어 확인해주세요.");
          } catch (error) {
            setError(String(error));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          계정 서명
          <input
            value={signature}
            maxLength={34}
            disabled={!loaded || busy}
            onChange={(e) => setSignature(e.target.value)}
            placeholder="@your_account 🌹"
            title={signatureHelp}
          />
        </label>
        <Button
          variant="secondary"
          size="large"
          type="submit"
          disabled={!loaded || busy || !signature.trim()}
        >
          서명 저장
        </Button>
      </form>
      {error ? (
        <Notice tone="danger">{error}</Notice>
      ) : (
        <StatusText live busy={busy}>
          {message}
        </StatusText>
      )}
    </Section>
  );
}
