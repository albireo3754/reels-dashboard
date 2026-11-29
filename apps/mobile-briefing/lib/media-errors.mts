// One vocabulary for the original-file relay: the Worker answers with these codes and the
// phone shows the matching sentence, so a failure is never collapsed into "열 수 없어요".
export const mediaErrors = {
  MEDIA_NOT_ENABLED: {status: 503, message: '원본 파일 열기는 준비 중이에요.', retry: false},
  NOT_FOUND: {status: 404, message: '등록된 자료에서 이 파일을 찾지 못했어요.', retry: false},
  DIRECTORY: {status: 400, message: '폴더는 원본으로 열 수 없어요.', retry: false},
  SOURCE_UNAVAILABLE: {status: 404, message: 'Mac에서 원본 파일을 찾지 못했어요. 위치를 확인해주세요.', retry: true},
  LOCAL_OFFLINE: {status: 503, message: 'Mac이 오프라인이에요. Mac이 연결되면 다시 시도해주세요.', retry: true},
  NOT_LOCAL: {status: 503, message: '원본이 iCloud에서 내려오는 중이에요. 다운로드가 끝나면 열 수 있어요.', retry: true},
  SOURCE_CHANGED: {status: 409, message: '원본 파일이 바뀌었어요. 다시 시도하면 최신 파일로 열어요.', retry: true},
  READ_TIMEOUT: {status: 504, message: 'Mac이 원본 파일 읽기를 끝내지 못했어요. 잠금이나 디스크 상태를 확인하고 다시 시도해주세요.', retry: true},
  RELAY_TIMEOUT: {status: 504, message: 'Mac에서 응답이 없어요. 연결을 확인하고 다시 시도해주세요.', retry: true},
  RELAY_FAILED: {status: 503, message: '원본 파일을 전달하지 못했어요. 다시 시도해주세요.', retry: true},
} as const;

export type MediaErrorCode = keyof typeof mediaErrors;

export const mediaErrorCodes = Object.keys(mediaErrors) as MediaErrorCode[];

export function isMediaErrorCode(value: string): value is MediaErrorCode {
  return (mediaErrorCodes as string[]).includes(value);
}

export function mediaErrorMessage(code: string): string {
  return isMediaErrorCode(code) ? mediaErrors[code].message : mediaErrors.RELAY_FAILED.message;
}
