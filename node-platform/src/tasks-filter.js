const filter = document.querySelector("#draft-filter");
const rows = [...document.querySelectorAll("#draft-table tbody tr")];
if (filter && rows.length) {
  const input = filter.querySelector("input");
  const clear = filter.querySelector("button");
  const count = filter.querySelector("output");
  const empty = document.querySelector("#draft-no-match");
  const normal = text => text.normalize("NFKC").trim().toLowerCase();
  const indexed = rows.map(row => ({ row, values: [0, 1].map(col => normal(row.cells[col].textContent)) }));
  function update() {
    const query = normal(input.value);
    let matches = 0;
    for (const { row, values } of indexed) {
      const visible = !query || values.some(value => value.includes(query));
      row.hidden = !visible;
      matches += Number(visible);
    }
    clear.disabled = !input.value;
    empty.hidden = matches !== 0;
    count.textContent = query ? matches + " 条匹配" : "";
  }
  filter.hidden = false;
  input.addEventListener("input", update);
  clear.addEventListener("click", () => {
    input.value = "";
    update();
    input.focus();
  });
  window.addEventListener("pageshow", update);
  update();
}
