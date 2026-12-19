const el = id => document.getElementById(id);
let selected = [];
let audit;
for (const id of ["files", "folder"]) {
    el(id).onchange = event => {
        selected = Array.from(event.target.files);
        el(id === "files" ? "folder" : "files").value = "";
        el("selection").textContent = selected.map(file => file.name).join(", ");
        el("report").hidden = true;
    };
}

async function request(path, method, payload) {
    const response = await fetch("/api/business-audit" + path, {
        method,
        headers: { Authorization: "Bearer " + localStorage.getItem("auditlens_token"),
                   "Content-Type": "application/json" },
        body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (response.status === 401) location.href = "/auditlens";
    if (!response.ok) throw Error(data.detail || "Audit failed. Check file sizes and server.");
    if (!data._id) throw Error("No saved audit yet.");
    return data;
}

function exportTable(name, rows, columns) {
    const button = document.createElement("button");
    button.textContent = name + ".csv";
    button.onclick = () => {
        const quote = value => '"' + String(value ?? "").replaceAll('"', '""') + '"';
        const fields = ["auditId", ...columns];
        const lines = rows.map(row => [audit._id, ...columns.map(key => row[key])].map(quote).join(","));
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([[fields.join(","), ...lines].join("\r\n")], {type:"text/csv"}));
        link.download = name + ".csv";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };
    el("exports").append(button);
}

function table(name, columns) {
    const rows = audit[name];
    exportTable(name, rows, columns);
    el(name).textContent = rows.length ? "" : "No records.";
    if (!rows.length) return;
    const grid = document.createElement("table");
    const heading = grid.insertRow();
    for (const key of columns) heading.insertCell().textContent = key.toUpperCase();
    for (const row of rows.slice(0, 100)) {
        const line = grid.insertRow();
        for (const key of columns) line.insertCell().textContent = row[key] ?? "—";
    }
    el(name).append(grid);
    if (rows.length > 100) el(name).append("Showing 100 rows. Export for all records.");
}

function render(data) {
    audit = data;
    el("summary").textContent = data.lines + " invoice lines · " + data.findings.length +
        " findings · Stock check " + (data.stockChecked ? "included" : "skipped");
    el("amounts").textContent = "Potential excess billing " + data.exposure.toFixed(2) +
        " (matched orders only) · " + (data.review ? "Reviewer-confirmed savings " +
        data.review.amount + " · " + data.review.evidence : "Awaiting review");
    el("review").reset();
    el("review").hidden = !!data.review || !data.exposure;
    el("amount").max = data.exposure;
    el("score").textContent = "Probability uses at least five past deliveries. Walk-forward Brier score " +
        (data.brier ?? "unavailable") + " across " + data.evaluated + " predictions. Lower is better.";
    el("exports").replaceChildren();
    exportTable("summary", [{...data, savings:data.review?.amount, evidence:data.review?.evidence}],
        ["created","lines","exposure","savings","evidence","stockChecked","brier","evaluated"]);
    table("findings", ["vendor","invoice","po","product","reason"]);
    table("risks", ["vendor","orders","late","probability"]);
    el("report").hidden = false;
}

async function execute(action) {
    el("status").textContent = "Processing…";
    const controls = document.querySelectorAll("input,button");
    controls.forEach(control => control.disabled = true);
    try {
        render(await action());
        el("status").textContent = "";
    } catch (error) {
        el("status").textContent = error.message;
    } finally {
        controls.forEach(control => control.disabled = false);
    }
}

el("run").onclick = () => execute(async () => {
    if (selected.reduce((sum, file) => sum + file.size, 0) > 1500000) throw Error("Batch exceeds 1.5 MB.");
    const files = {};
    for (const file of selected) {
        const name = file.name.toLowerCase();
        if (!name.endsWith(".csv") || name in files) throw Error("Use unique CSV filenames only.");
        files[name] = await file.text();
    }
    return request("", "POST", { files });
});
el("latest").onclick = () => execute(() => request("/latest", "GET"));
el("review").onsubmit = event => {
    event.preventDefault();
    execute(() => request("/" + audit._id + "/review", "PUT",
        {amount:Number(el("amount").value), evidence:el("evidence").value}));
};
