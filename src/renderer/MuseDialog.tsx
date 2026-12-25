import { useEffect, useRef, useState } from "react";
import type { ConversationMessage } from "../shared/lib/conversation";
import {
  museMessageLimit,
  type MuseBridge,
  type MuseResult,
} from "../domain/workbench/muse-chat";
import { ConversationFeed } from "../shared/ui/ConversationFeed";
import { Button, Dialog, Notice } from "../shared/ui/primitives";

const feedback: Record<MuseResult, string> = {
  complete: "",
  unpaired: "이 Mac에서 Muse 기기 등록을 확인해 주세요.",
  offline: "Muse에 연결하지 못했어요. 네트워크와 기기 등록을 확인해 주세요.",
  busy: "먼저 보낸 메시지의 답변을 기다려 주세요.",
  invalid: "메시지 길이를 확인해 주세요.",
  interrupted:
    "답변을 끝까지 확인하지 못했어요. 다시 보내기 전에 Muse 앱을 확인해 주세요.",
  stopped: "답변 받기를 멈췄어요. Muse에서 작업은 계속될 수 있어요.",
};

function line(body: string, mine = false): ConversationMessage {
  const sender = mine ? "나" : "Muse";
  return {
    id: crypto.randomUUID(),
    sender,
    senderLabel: sender,
    avatar: sender[0],
    at: new Date().toISOString(),
    body,
  };
}

export function MuseDialog({
  api,
  open,
  onClose,
}: {
  api: MuseBridge;
  open: boolean;
  onClose: () => void;
}) {
  const [paired, setPaired] = useState<boolean>();
  const [draft, setDraft] = useState("");
  const [history, setHistory] = useState<ConversationMessage[]>([]);
  const [waiting, setWaiting] = useState(false);
  const [notice, setNotice] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    let current = true;
    void api
      .paired()
      .catch(() => false)
      .then((value) => {
        if (current) setPaired(value);
      });
    return () => {
      current = false;
    };
  }, [api, open]);

  useEffect(() => {
    if (open && paired) input.current?.focus();
  }, [open, paired]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [open, history, notice]);

  async function send() {
    const text = draft.trim();
    if (!text || waiting || !paired) return;
    setWaiting(true);
    setDraft("");
    setNotice("");
    const question = line(text, true);
    const answer = line("");
    setHistory((previous) => [...previous.slice(-98), question]);
    const result = await api
      .send(text, (body) => {
        setHistory((previous) => [
          ...previous.filter((item) => item.id !== answer.id),
          { ...answer, body },
        ]);
      })
      .catch(() => "interrupted" as const);
    if (result === "unpaired") setPaired(false);
    if (["unpaired", "busy", "invalid", "offline"].includes(result)) {
      setHistory((previous) =>
        previous.filter((item) => item.id !== question.id),
      );
      setDraft(text);
    }
    setNotice(feedback[result]);
    setWaiting(false);
    input.current?.focus();
  }

  return (
    <Dialog
      open={open}
      data-modal-form=""
      title="Muse 채팅"
      aria-label="Muse 채팅"
      size="large"
      onClose={onClose}
      footer={
        paired ? (
          <>
            <textarea
              ref={input}
              rows={2}
              aria-label="Muse 메시지"
              value={draft}
              placeholder="메시지 입력 · Enter 전송 · Shift+Enter 줄바꿈"
              maxLength={museMessageLimit}
              readOnly={waiting}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key !== "Enter" ||
                  event.shiftKey ||
                  event.nativeEvent.isComposing ||
                  event.keyCode === 229
                )
                  return;
                event.preventDefault();
                if (!event.repeat) void send();
              }}
            />
            {waiting ? (
              <Button onClick={() => void api.stop()}>수신 중지</Button>
            ) : (
              <Button
                variant="primary"
                disabled={!draft.trim()}
                onClick={() => void send()}
              >
                전송
              </Button>
            )}
          </>
        ) : (
          paired === false && (
            <Button
              variant="primary"
              onClick={() =>
                void api
                  .paired()
                  .then(setPaired)
                  .catch(() => setPaired(false))
              }
            >
              등록 다시 확인
            </Button>
          )
        )
      }
    >
      {paired === undefined ? (
        <p role="status">기기 등록 확인 중…</p>
      ) : !paired ? (
        <>
          <p>이 Mac을 Muse에 한 번 등록해 주세요.</p>
          <ol>
            <li>
              Mac 터미널에서 <code>muse-client pair</code>를 실행하고 SDK 토큰을
              입력하세요.
            </li>
            <li>
              휴대폰 Muse 앱에서 Settings → Devices → Developer mode를 켜세요.
            </li>
            <li>
              Add Device에서 터미널에 나온 MuseGadget을 선택하고 Use current
              connection을 누르세요.
            </li>
          </ol>
          <p className="ui-meta">
            등록이 끝나면 아래 버튼을 눌러 주세요. 토큰은 채팅에 입력하지
            마세요.
          </p>
        </>
      ) : (
        <>
          <p className="ui-meta">
            Muse 기본 대화에 입력한 메시지만 보냅니다. 이 창에는 앱을 연 뒤 나눈
            대화만 표시됩니다.
          </p>
          {history.length > 0 && (
            <ConversationFeed messages={history} label="Muse 대화" />
          )}
          {waiting && (
            <p className="ui-meta" role="status">
              답변 받는 중…
            </p>
          )}
          {notice && <Notice tone="warning">{notice}</Notice>}
          <div ref={end} />
        </>
      )}
    </Dialog>
  );
}
