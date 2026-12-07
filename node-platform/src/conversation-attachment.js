(() => {
  const panel = document.querySelector(".dispatch-attachment");
  if (!panel) return;
  const form = panel.closest("form");
  const fileInput = panel.querySelector("input[type=file]");
  const select = panel.querySelector("[data-pick-file]");
  const remove = panel.querySelector("[data-remove-file]");
  const status = panel.querySelector("[data-file-status]");
  const send = form.querySelector("button[type=submit]");
  const help = "支持一个 .txt 文件，最多 4 KiB。";
  let attachment = null;
  let selection = 0;
  let reading = false;
  let issue = "";

  function render() {
    remove.hidden = !attachment && !reading && !issue;
    send.disabled = reading || Boolean(issue && !attachment);
    const selected = attachment && (attachment.name + " · " + attachment.size + " 字节");
    status.textContent = reading ? "正在读取文件…" : issue
      ? (selected ? issue + " 保留上一个附件：" + selected : issue + " 请重新选择或移除后发送。")
      : selected || help;
  }

  select.addEventListener("click", () => fileInput.click());
  remove.addEventListener("click", () => {
    selection += 1;
    attachment = null;
    reading = false;
    issue = "";
    fileInput.value = "";
    render();
    select.focus();
  });
  fileInput.addEventListener("change", async () => {
    const [file] = fileInput.files;
    if (!file) return;
    // Allow reselecting the same filename after fixing the contents.
    fileInput.value = "";
    const current = ++selection;
    issue = "";
    if (!/\.txt$/i.test(file.name) || file.name.length > 120 || /[\\/\p{Cc}]/u.test(file.name) ||
        !file.name.isWellFormed() || file.size < 1 || file.size > 4096) {
      reading = false;
      issue = "新文件无效：" + help;
      render();
      return;
    }
    reading = true;
    render();
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (current !== selection) return;
      if (bytes.includes(0)) throw new Error("Invalid text");
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      attachment = { name: file.name, size: bytes.length, content: btoa(String.fromCharCode(...bytes)) };
    } catch {
      if (current !== selection) return;
      issue = "文件读取失败，请选择 UTF-8 .txt 文件。";
    } finally {
      if (current === selection) {
        reading = false;
        render();
      }
    }
  });
  form.addEventListener("submit", event => {
    if (send.disabled) event.preventDefault();
  });
  form.addEventListener("formdata", ({ formData }) => {
    if (!attachment) return;
    formData.set("attachmentName", attachment.name);
    formData.set("attachmentContent", attachment.content);
  });
  panel.hidden = false;
})();
