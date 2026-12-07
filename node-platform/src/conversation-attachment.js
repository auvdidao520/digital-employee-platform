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

  function clear() {
    selection += 1;
    attachment = null;
    fileInput.value = "";
    remove.hidden = true;
    send.disabled = false;
    status.textContent = help;
  }

  select.addEventListener("click", () => fileInput.click());
  remove.addEventListener("click", () => { clear(); select.focus(); });
  fileInput.addEventListener("change", async () => {
    const [file] = fileInput.files;
    if (!file) return;
    clear();
    const current = selection;
    if (!/\.txt$/i.test(file.name) || file.size < 1 || file.size > 4096) {
      status.textContent = "未添加附件：" + help;
      return;
    }
    status.textContent = "正在读取文件…";
    send.disabled = true;
    remove.hidden = false;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (current !== selection) return;
      if (bytes.includes(0)) throw new Error("Invalid text");
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      attachment = { name: file.name, content: btoa(String.fromCharCode(...bytes)) };
      status.textContent = file.name + " · " + file.size + " 字节";
    } catch {
      if (current !== selection) return;
      clear();
      status.textContent = "文件读取失败，请选择 UTF-8 .txt 文件。";
    } finally {
      if (current === selection) send.disabled = false;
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
