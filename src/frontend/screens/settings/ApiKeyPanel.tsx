import { useEffect, useId, useRef, useState } from "react";
import { apiCreditFeatures, type ApiCreditBridge, type CreditProvider } from "../../../domain/credit/api-credit";
import {
  apiAddressNames, pastedApiKey,
  type ApiKeyPasteIssue, type ApiKeyRead, type ApiKeySaveResult, type ApiKeySource, type ApiKeyStatus,
} from "../../../domain/credit/api-key";
import { Button, Dialog, Notice, Section, SectionHeader, StatusText } from "../../ui/primitives";

const providers = {
  openai: {
    label: "OpenAI",
    help: "음성 전사와 회의록에 필요해요.",
    placeholder: "sk-proj-…",
    console: "https://platform.openai.com/api-keys",
  },
  claude: {
    label: "Claude",
    help: "OpenAI로 회의록을 만들지 못할 때 써요. 없어도 돼요.",
    placeholder: "sk-ant-…",
    console: "https://platform.claude.com/settings/keys",
  },
} as const;
const sourceLabel: Record<ApiKeySource, string> = { settings: "설정에 저장", env: "환경변수", file: "파일" };

const pasteIssue: Record<ApiKeyPasteIssue, Record<CreditProvider, string> | string> = {
  empty: "API 키를 붙여넣어 주세요.",
  "other-provider": {
    openai: "Claude 키예요. 아래 Claude 칸에 붙여넣어 주세요.",
    claude: "OpenAI 키예요. 위 OpenAI 칸에 붙여넣어 주세요.",
  },
  whitespace: "키 가운데에 공백이나 줄바꿈이 있어요. 키만 다시 복사해 주세요.",
  "not-api-key": {
    openai: "관리자 키는 쓸 수 없어요. OpenAI 콘솔에서 프로젝트 키를 만들어 주세요.",
    claude: "관리자 키나 로그인 토큰은 쓸 수 없어요. Claude Console에서 API 키를 만들어 주세요.",
  },
  joined: "키가 두 개 이어 붙었어요. 칸을 비우고 키 하나만 붙여넣어 주세요.",
  cut: "키가 잘렸거나 일부가 가려져 있어요. 콘솔에서 전체를 다시 복사해 주세요.",
  format: {
    openai: "sk-proj-로 시작하는 프로젝트 키가 필요해요. OpenAI 콘솔에서 프로젝트 키를 만들어 주세요.",
    claude: "sk-ant-로 시작하는 Claude Console의 API 키가 필요해요.",
  },
};
const issueText = (issue: ApiKeyPasteIssue, provider: CreditProvider) => {
  const text = pasteIssue[issue];
  return typeof text === "string" ? text : text[provider];
};

const tailText = ({ tail }: ApiKeyRead) => (tail ? `끝 4자리 ${tail}` : "");

function blockText({ active: { block, source }, provider, pinned }: ApiKeyStatus): string {
  switch (block) {
    case "unofficial-address":
      return `API 주소가 공식 주소가 아니라서 키를 쓰지 않았어요. ${apiAddressNames[provider]} 설정을 확인해 주세요.`;
    case "unsafe-file":
      return `${pinned ? "앱을 켤 때 지정한 키 파일" : "키 파일"}의 권한이나 형식이 안전하지 않아 쓰지 않았어요. 링크가 아닌 파일인지, 권한이 0600인지 확인해 주세요.`;
    case "missing-file":
      return "앱을 켤 때 지정한 키 파일을 찾을 수 없어요. 파일 경로를 확인해 주세요.";
    case "stored-unreadable":
      return "저장된 키 파일을 읽을 수 없어요. OpenAI와 Claude 키를 다시 저장해 주세요.";
    default:
      return `${source === "settings" ? "설정에 저장한" : `${sourceLabel[source ?? "file"]}에 있는`} 값이 ${providers[provider].label} API 키 형식이 아니에요.`;
  }
}

/** What deleting the saved key changes, from the same lookup the calls use. */
function removalText({ provider, active, fallback, pinned }: ApiKeyStatus): string {
  const { label } = providers[provider];
  const kept = "이 Mac에 저장한 키만 지워요.";
  const both = active.block === "stored-unreadable" ? "읽을 수 없는 파일이라 OpenAI와 Claude에 저장한 키가 함께 지워져요. " : "";
  if (pinned) return `지금은 앱을 켤 때 지정한 키 파일을 쓰고 있어 달라지는 기능이 없어요. ${kept}`;
  if (fallback.source && !fallback.block) {
    const tail = tailText(fallback);
    return `${both}삭제하면 ${sourceLabel[fallback.source]}의 키${tail && `(${tail})`}를 써요. ${kept}`;
  }
  const features = Object.values(apiCreditFeatures)
    .filter((feature) => (feature.providers as readonly CreditProvider[]).includes(provider))
    .map((feature) => feature.label)
    .join(", ");
  return `${both}이 키를 쓰는 기능(${features})에서 ${label}를 쓸 수 없게 돼요. ${kept} 키를 폐기하려면 ${label} 콘솔에서 지워주세요.`;
}

/** Another screen asks for a provider's field. A new object is a new request. */
export type ApiKeyRequest = { provider: CreditProvider };

/** 설정 화면의 무테 섹션. 제공자마다 API 키를 붙여넣어 이 Mac에 저장하고, 바꾸고, 지운다. */
export function ApiKeyPanel({ api, onChanged, request, onRequestDone }: {
  api: ApiCreditBridge;
  /** The keys changed: whoever shows whether a feature can call reads it again. */
  onChanged: () => unknown;
  request?: ApiKeyRequest;
  onRequestDone: () => void;
}) {
  const [keys, setKeys] = useState<ApiKeyStatus[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    api.keys().then((value) => live && setKeys(value), () => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [api]);
  return (
    <Section divided className="settings-section">
      <SectionHeader
        title="API 키"
        description="음성 전사와 회의록 같은 유료 기능에 써요. 키는 이 Mac에만 저장하고 다시 보여주지 않아요."
      />
      {failed && <Notice tone="danger">API 키 상태를 읽지 못했어요. 설정 화면을 다시 열어 주세요.</Notice>}
      {keys?.map((status) => (
        <ProviderKey
          key={status.provider}
          api={api}
          status={status}
          onKeys={(next) => {
            setKeys(next);
            void onChanged();
          }}
          request={request?.provider === status.provider ? request : undefined}
          onRequestDone={onRequestDone}
        />
      ))}
    </Section>
  );
}

function ProviderKey({ api, status, onKeys, request, onRequestDone }: {
  api: ApiCreditBridge;
  status: ApiKeyStatus;
  onKeys: (keys: ApiKeyStatus[]) => void;
  request?: ApiKeyRequest;
  onRequestDone: () => void;
}) {
  const { provider, active, stored, pinned } = status;
  const { label, help, placeholder, console: consoleUrl } = providers[provider];
  // The pasted key lives only here: it is gone when it is saved, cancelled or the screen closes.
  const [value, setValue] = useState("");
  const [shown, setShown] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [error, setError] = useState<{ text: string; field: boolean }>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<"save" | "remove">();
  const [confirming, setConfirming] = useState(false);
  const [focus, setFocus] = useState<"entry" | "remove">();
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const replace = useRef<HTMLButtonElement>(null);
  const remove = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const id = useId();

  const connected = active.source !== null && !active.block;
  const editing = !pinned && (!connected || replacing);
  // Where the work goes on: the field, or the button that opens it.
  const entry = () => input.current ?? replace.current ?? heading.current;
  // The button that was pressed may be gone after a save or a delete; do not leave the focus on the page.
  useEffect(() => {
    if (!focus) return;
    ((focus === "remove" && remove.current) || entry())?.focus();
    setFocus(undefined);
  }, [focus]);
  useEffect(() => {
    if (!request) return;
    heading.current?.scrollIntoView({ block: "center" });
    entry()?.focus({ preventScroll: true });
    onRequestDone();
  }, [request, onRequestDone]);
  // The dialog gives its close button the first focus; the safe answer should have it.
  useEffect(() => {
    if (confirming) keep.current?.focus();
  }, [confirming]);

  const clear = () => {
    setValue("");
    setShown(false);
    setReplacing(false);
    setError(undefined);
  };
  const check = (text: string) => {
    const pasted = pastedApiKey(provider, text);
    setError("issue" in pasted ? { text: issueText(pasted.issue, provider), field: true } : undefined);
    return pasted;
  };
  const act = async (kind: "save" | "remove", call: () => Promise<ApiKeySaveResult>) => {
    setBusy(kind);
    setMessage("");
    setError(undefined);
    // The bridge's own error text can hold internals; every failure reads the same here.
    const result = await call().catch((): ApiKeySaveResult => ({ ok: false, issue: "not-saved" }));
    setBusy(undefined);
    if (result.ok) {
      clear();
      onKeys(result.keys);
      setMessage(kind === "save"
        ? `${label} 키를 저장했어요. 형식만 확인했고, 실제 사용 가능 여부는 처음 쓸 때 알 수 있어요.`
        : `${label} 키를 삭제했어요.`);
    } else if (kind === "remove") {
      setError({ text: "키를 삭제하지 못했어요. 저장된 키를 계속 써요. 다시 시도해주세요.", field: false });
    } else if (result.issue === "pinned") {
      setError({ text: "앱을 켤 때 지정한 키 파일을 쓰고 있어 저장하지 않았어요.", field: false });
    } else if (result.issue === "not-saved") {
      setError({ text: `키를 저장하지 못했어요. ${connected ? "기존 키를 계속 써요. " : ""}다시 시도해주세요.`, field: false });
    } else {
      setError({ text: issueText(result.issue, provider), field: true });
    }
    setFocus(!result.ok && kind === "remove" ? "remove" : "entry");
  };
  const errorId = `${id}-error`;
  const replaceLabel = active.source === "settings" ? "키 교체" : "이 앱에 키 저장";
  // A key saved here goes to the same address, so it would not help against an unofficial one.
  const overrideNote = editing && (active.source === "env" || active.source === "file") && active.block !== "unofficial-address"
    ? `저장하면 ${sourceLabel[active.source]}의 ${active.block ? "값" : "키"} 대신 이 키를 써요.` : "";

  return (
    <div className="settings-subsection api-key" role="group" aria-labelledby={`${id}-name`}>
      <h3 id={`${id}-name`} ref={heading} tabIndex={-1}>{label}</h3>
      <p className="ui-meta">
        {help}{" "}
        <a href={consoleUrl} target="_blank" rel="noopener noreferrer"
          aria-label={`${label} 콘솔에서 키 만들기, 브라우저에서 열림`}>
          키 만들기 ↗
        </a>
      </p>
      <div className="settings-line">
        {active.block ? (
          <Notice tone="warning">{blockText(status)}</Notice>
        ) : (
          <span>
            {connected ? ["연결됨", tailText(active), sourceLabel[active.source!]].filter(Boolean).join(" · ") : "키 없음"}
          </span>
        )}
        {connected && !editing && !pinned && (
          <Button ref={replace} disabled={!!busy} aria-label={`${label} ${replaceLabel}`}
            onClick={() => {
              setReplacing(true);
              setMessage("");
              setError(undefined);
              setFocus("entry");
            }}>
            {replaceLabel}
          </Button>
        )}
        {stored && (
          <Button ref={remove} disabled={!!busy} aria-label={`${label} 키 삭제`} onClick={() => setConfirming(true)}>
            삭제
          </Button>
        )}
      </div>
      {pinned && !active.block && (
        <p className="ui-meta">앱을 켤 때 지정한 키 파일을 쓰고 있어요. 여기에 저장한 키는 쓰지 않아요.</p>
      )}
      {editing && (
        <form
          className="settings-form api-key-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (busy) return;
            const pasted = check(value);
            if ("issue" in pasted) input.current?.focus();
            else void act("save", () => api.saveKey({ provider, value: pasted.key }));
          }}
        >
          <label>
            {label} API 키
            <input
              ref={input}
              type={shown ? "text" : "password"}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              value={value}
              placeholder={placeholder}
              disabled={!!busy}
              aria-invalid={error?.field || undefined}
              aria-describedby={error ? errorId : undefined}
              onPaste={(e) => {
                // A paste is a whole key, so it replaces what is there: the hidden text would not show two keys joined.
                // The field itself drops line breaks, which would hide that two lines were pasted.
                e.preventDefault();
                const text = e.clipboardData.getData("text");
                const pasted = check(text);
                setMessage("");
                setValue("key" in pasted ? pasted.key : text.trim().replace(/\s+/g, " "));
              }}
              onChange={(e) => {
                setValue(e.target.value);
                setMessage("");
                setError(undefined);
              }}
              onBlur={() => {
                // Leaving the field reports a wrong key; it does not clear a message about a failed save.
                if (value.trim() && !busy && "issue" in pastedApiKey(provider, value)) check(value);
              }}
            />
          </label>
          <Button size="large" disabled={!!busy} aria-pressed={shown}
            aria-label={`${label} API 키 보기`} onClick={() => setShown(!shown)}>
            보기
          </Button>
          <Button variant="secondary" size="large" type="submit" disabled={!!busy} aria-label={`${label} 키 저장`}>
            저장
          </Button>
          {connected && (
            <Button size="large" disabled={!!busy} aria-label={`${label} 키 입력 취소`}
              onClick={() => {
                clear();
                setFocus("entry");
              }}>
              취소
            </Button>
          )}
        </form>
      )}
      {/* One line is always kept for these, so an error on blur does not move the button being clicked. */}
      <div className="api-key-message">
        {error && <StatusText id={errorId} role="alert" tone="danger">{error.text}</StatusText>}
        <StatusText live busy={!!busy}>
          {busy ? (busy === "save" ? "저장 중…" : "삭제 중…") : error ? "" : message || overrideNote}
        </StatusText>
      </div>
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        size="small"
        title={`${label} API 키를 삭제할까요?`}
        aria-label={`${label} API 키를 삭제할까요?`}
        footer={
          <>
            <Button ref={keep} onClick={() => setConfirming(false)}>취소</Button>
            <Button variant="danger" onClick={() => {
              setConfirming(false);
              void act("remove", () => api.removeKey(provider));
            }}>
              삭제
            </Button>
          </>
        }
      >
        <p>{removalText(status)}</p>
      </Dialog>
    </div>
  );
}
