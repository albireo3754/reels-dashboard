import { FormInbox } from "./FormInbox";
import "./input-forms.css";

/**
 * The input form page, without the app shell: the window `reels_open_input_form` opens
 * (`/?form=<id>`) and the workflow server's own web page. Dashboard sessions and agent
 * sessions share these questions and answers (docs/shared-input-forms.md).
 */
export function InputFormPage() {
  return (
    <main className="input-form-shell">
      <FormInbox />
    </main>
  );
}
