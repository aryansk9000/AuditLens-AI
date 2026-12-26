"""
management.py - the management report of Phase 9: one PDF to read or print, one Excel workbook to work with.

Both are made from the dashboard's summary (backend/services/overview.service.js), so the report and the dashboard
always show the same numbers. The PDF is drawn with Matplotlib (no extra library); the Excel charts are real Excel
charts that can be edited. No model or algorithm is named.
"""
import textwrap
from datetime import datetime

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
from matplotlib.backends.backend_pdf import PdfPages
from matplotlib.patches import FancyBboxPatch, Rectangle
from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.styles import Alignment, Font

from app.analytics.report import BOLD, TITLE, _table, _widths

INK, MUTED, LINE, GREEN, NAVY = "#10213a", "#62748a", "#d8e5dc", "#1fa35f", "#13253f"
BLUE = "#2e6bd9"
LEVEL = {"high": "#d93a3a", "medium": "#e0930f", "low": "#1fa35f"}
A4, LEFT, RIGHT = (8.27, 11.69), 0.07, 0.93
LIMITS = ["Potential exposure is money that MAY be at risk. It becomes a loss, or a saving, only after a person has checked the finding.",
          "High risk means a high estimated probability, not proof. False alarms and missed problems are both possible.",
          "Findings and risk come from the latest business audit and the latest scored file in the period. Several audits are never added up, because they can cover the same invoices.",
          "Amounts are taken from the uploaded files as they are and are shown in the company's currency without conversion."]


# ----------------------------------------------------------------------------- formatting

def num(value, decimals=0):
    return "–" if value is None else f"{value:,.{decimals}f}"


def cash(value, currency):
    return "–" if value is None else f"{currency} {value:,.2f}"


def short_cash(value, currency):
    """Compact for tiles: INR 2.29M."""
    if value is None:
        return "–"
    for size, unit in ((1e9, "B"), (1e6, "M"), (1e4, "K")):
        if abs(value) >= size:
            return f"{currency} {value / (1e3 if unit == 'K' else size):,.2f}{unit}" if unit != "K" else f"{currency} {value / 1e3:,.1f}K"
    return f"{currency} {value:,.0f}"


def pct(score):
    return "99%+" if score >= 0.995 else f"{100 * score:.1f}%"


def day(value):
    if not value:
        return "–"
    return datetime.fromisoformat(str(value).replace("Z", "+00:00")).strftime("%d %b %Y")


def cut(text, length):
    text = " ".join(str(text or "–").split())
    return text if len(text) <= length else text[:length - 1].rstrip() + "…"


def _style():
    installed = {font.name for font in font_manager.fontManager.ttflist}
    # the first font that has a character is used, so Indian scripts in vendor names work on Windows
    fonts = [name for name in ("Segoe UI", "DejaVu Sans", "Nirmala UI", "Microsoft YaHei") if name in installed]
    return {"font.family": fonts or ["DejaVu Sans"], "text.parse_math": False, "pdf.fonttype": 42, "axes.spines.top": False, "axes.spines.right": False,
            "axes.spines.left": False, "axes.edgecolor": LINE, "text.color": INK, "axes.labelcolor": MUTED, "xtick.color": MUTED, "ytick.color": INK}


# ----------------------------------------------------------------------------- PDF

class Pdf:
    """A small page writer: keeps a cursor (y, from 1 at the top to 0) and starts a new page when a block does not fit."""

    def __init__(self, path, footer):
        self.book, self.footer, self.figure, self.pages, self.y = PdfPages(path), footer, None, 0, 0

    def new_page(self):
        self.close_page()
        self.figure, self.y = plt.figure(figsize=A4), 0.95
        self.pages += 1

    def close_page(self):
        if self.figure is None:
            return
        self.figure.text(LEFT, 0.03, self.footer, fontsize=7.5, color=MUTED)
        self.figure.text(RIGHT, 0.03, f"Page {self.pages}", fontsize=7.5, color=MUTED, ha="right")
        self.book.savefig(self.figure)
        plt.close(self.figure)
        self.figure = None

    def need(self, height):
        if self.figure is None or self.y - height < 0.06:
            self.new_page()

    def text(self, x, text, size=9, color=INK, weight="normal", ha="left"):
        self.figure.text(x, self.y, text, fontsize=size, color=color, fontweight=weight, ha=ha, va="top")

    def heading(self, text, note=None, room=0.12):
        self.need(room)
        if self.y < 0.94:
            self.y -= 0.014
        self.text(LEFT, text, 13, NAVY, "bold")
        self.y -= 0.026
        if note:
            self.paragraph(note, MUTED, 8.5)
        self.y -= 0.004

    def paragraph(self, text, color=INK, size=9, dot=None, width=142):
        lines = textwrap.wrap(" ".join(str(text).split()), width) or [""]
        self.need(0.0155 * len(lines) + 0.006)
        if dot:
            self.figure.text(LEFT + 0.004, self.y + 0.001, "■", fontsize=size - 1, color=dot, va="top")
        for line in lines:
            self.text(LEFT + (0.026 if dot else 0), line, size, color)
            self.y -= 0.0155
        self.y -= 0.006

    def bars(self, title, items, color, note=None, full=None):
        """Horizontal bars: items = [(label, value, value text, colour or None)]; full = the value of a full-length bar."""
        height = 0.021 * len(items) + 0.01
        self.need(height + 0.075)
        self.text(LEFT, title, 10, INK, "bold")
        self.y -= 0.021
        if note:
            self.text(LEFT, note, 8, MUTED)
            self.y -= 0.018
        axis = self.figure.add_axes([LEFT + 0.27, self.y - height, 0.47, height])
        values = [item[1] for item in items]
        axis.barh(range(len(items)), values, height=0.62, color=[item[3] or color for item in items])
        axis.set_yticks(range(len(items)), [cut(item[0], 38) for item in items], fontsize=8)
        axis.set_xticks([])
        axis.spines["bottom"].set_visible(False)
        axis.tick_params(length=0)
        axis.set_ylim(len(items) - 0.4, -0.6)
        top = full or max(values) or 1
        axis.set_xlim(0, top * 1.02)
        axis.axvline(0, color=LINE, lw=1)
        for i, item in enumerate(items):
            axis.text(item[1] + top * 0.015, i, item[2], va="center", fontsize=8, color=INK)
        self.y -= height + 0.022

    def table(self, columns, rows):
        """columns = [(title, x position, align, characters)]. The header is repeated on every page."""
        def header():
            self.figure.add_artist(Rectangle((LEFT, self.y - 0.019), RIGHT - LEFT, 0.022, color="#e8f5ee", transform=self.figure.transFigure, zorder=0))
            for title, x, align, _length in columns:
                self.figure.text(x, self.y - 0.0025, title, fontsize=7.8, fontweight="bold", color="#126b40", ha=align, va="top")
            self.y -= 0.025
        self.need(0.07)
        header()
        for row in rows:
            cells = [textwrap.wrap(" ".join(str(value if value not in (None, "") else "–").split()), length, max_lines=3, placeholder=" …") or ["–"]
                     for value, (_title, _x, _align, length) in zip(row, columns)]
            height = 0.0135 * max(len(cell) for cell in cells) + 0.007
            if self.y - height < 0.06:
                self.new_page()
                header()
            for cell, (_title, x, align, _length) in zip(cells, columns):
                for n, line in enumerate(cell):
                    self.figure.text(x, self.y - 0.0135 * n, line, fontsize=7.8, ha=align, va="top")
            self.y -= height
            self.figure.add_artist(plt.Line2D([LEFT, RIGHT], [self.y + 0.003] * 2, color=LINE, lw=0.6))
        self.y -= 0.02


def _tiles(o):
    currency, audit, risk, quality = o["company"]["currency"], o["audit"], o["risk"], o["quality"]
    return [
        ("Data quality", f"{quality['averageBefore']:.1f} / 100" if quality else "–", f"average of {num(quality['files'])} file(s)" if quality else "no file analysed"),
        ("Audit findings", num(audit["findings"]["total"]) if audit else "–", f"{num(audit['openHigh'])} high still open" if audit else "no audit run"),
        ("Open exposure", short_cash(audit["openExposure"], currency) if audit else "–", "to be reviewed" if audit else "no audit run"),
        ("High-risk lines", num(risk["bands"]["high"]) if risk else "–", f"of {num(risk['rows'])} scored" if risk else "no file scored"),
        ("Amount on them", short_cash(risk["amount"], currency) if risk else "–", "to be checked first" if risk else "no file scored"),
        ("Verified savings", short_cash(o["savings"]["amount"], currency), f"{num(o['savings']['audits'])} reviewed audit(s)"),
    ]


def write_pdf(path, o, title, author):
    company, currency = o["company"]["name"], o["company"]["currency"]
    period = o["period"]["label"] + (f" ({day(o['period']['from'])} to {day(o['period']['to'])})" if o["period"]["from"] else f" (until {day(o['period']['to'])})")
    with plt.rc_context(_style()):
        pdf = Pdf(path, f"AuditLens AI · {cut(company, 60)} · {day(o['generatedAt'])}")
        try:
            pdf.new_page()
            pdf.figure.add_artist(Rectangle((0, 0.885), 1, 0.115, color=NAVY, transform=pdf.figure.transFigure))
            pdf.figure.add_artist(Rectangle((0, 0.881), 1, 0.004, color=GREEN, transform=pdf.figure.transFigure))
            pdf.figure.text(LEFT, 0.972, "AUDITLENS AI", fontsize=8, color="#b9ebcf", fontweight="bold", va="top")
            pdf.figure.text(LEFT, 0.953, cut(title, 60), fontsize=19, color="white", fontweight="bold", va="top")
            pdf.figure.text(LEFT, 0.914, cut(f"{company} · {period}", 105), fontsize=9.5, color="#b8c6da", va="top")
            for n, (label, value, foot) in enumerate(_tiles(o)):
                x, y = LEFT + (n % 3) * 0.2925, 0.775 - (n // 3) * 0.1
                pdf.figure.add_artist(FancyBboxPatch((x, y), 0.275, 0.085, boxstyle="round,pad=0,rounding_size=0.008", fc="white", ec=LINE, transform=pdf.figure.transFigure))
                pdf.figure.text(x + 0.015, y + 0.072, label, fontsize=8.5, color=MUTED, va="top")
                pdf.figure.text(x + 0.015, y + 0.054, value, fontsize=15, fontweight="bold", va="top")
                pdf.figure.text(x + 0.015, y + 0.02, foot, fontsize=8, color=MUTED, va="top")
            pdf.y = 0.645
            pdf.heading("What needs attention")
            for item in o["messages"] or [{"level": "low", "text": "Nothing needs attention in this period."}]:
                pdf.paragraph(item["text"], dot=LEVEL[item["level"]], width=134)
            pdf.paragraph("Red = act first, amber = review, green = in order.", MUTED, 8)

            if o["audit"]:
                audit = o["audit"]
                pdf.heading("Business audit", f"Latest audit in the period: {day(audit['at'])}, {len(audit['files'])} file(s), by {audit['by'] or 'a former member'}. "
                            f"Findings: {audit['findings']['high']} high, {audit['findings']['medium']} medium, {audit['findings']['low']} low. "
                            f"Reviewed: {audit['review']['confirmed']} confirmed, {audit['review']['dismissed']} dismissed, {audit['review']['resolved']} resolved.", room=0.18 + 0.021 * min(8, len(audit["byCheck"])))
                if audit["byCheck"]:
                    pdf.bars("Findings by check", [(item["label"], item["count"], num(item["count"]), LEVEL[item["severity"]]) for item in audit["byCheck"][:8]], GREEN,
                             "Red = high severity, amber = medium, green = low"
                             + (f". The 8 most serious of {len(audit['byCheck'])} checks; the Excel workbook has all" if len(audit["byCheck"]) > 8 else ""))
                if audit["largest"]:
                    pdf.need(0.16)
                    pdf.text(LEFT, "Largest open findings", 10, INK, "bold")
                    pdf.y -= 0.024
                    pdf.table([("Severity", LEFT + 0.008, "left", 9), ("Finding", 0.15, "left", 24), ("What was found", 0.335, "left", 80), (f"Exposure ({currency})", RIGHT - 0.008, "right", 16)],
                              [(item["severity"].capitalize(), item["label"], item["message"], num(item["exposure"], 2)) for item in audit["largest"][:12]])

            if o["risk"]:
                risk = o["risk"]
                pdf.heading("Invoice risk", f"{risk['label']} for \"{cut(risk['file'], 60)}\", scored {day(risk['at'])}: {num(risk['bands']['high'])} high, {num(risk['bands']['medium'])} medium and "
                            f"{num(risk['bands']['low'])} low-risk lines." + (f" About {num(risk['expected'])} real problems are expected in the file." if risk["expected"] is not None else ""), room=0.18 + 0.021 * len(risk["vendors"]))
                if risk["vendors"]:
                    pdf.bars("High-risk lines by vendor", [(item["vendor"], item["lines"], num(item["lines"]), None) for item in risk["vendors"]], BLUE,
                             None if risk["complete"] else "Counted in the 1,000 riskiest lines, so the real numbers can be higher")
                if risk["top"]:
                    pdf.need(0.16)
                    pdf.text(LEFT, "Riskiest invoice lines", 10, INK, "bold")
                    pdf.y -= 0.024
                    pdf.table([("Risk", LEFT + 0.008, "left", 7), ("Vendor and invoice", 0.135, "left", 34), ("Why", 0.385, "left", 76), (f"Amount ({currency})", RIGHT - 0.008, "right", 16)],
                              [(pct(item["score"]), f"{item['vendor']} · {item['invoice'] or 'row ' + str(item['row'])}", "; ".join(item["reasons"]), num(item["amount"], 2)) for item in risk["top"][:12]])

            if o["vendors"]["list"]:
                pdf.heading("Vendors to watch", f"{num(o['vendors']['flagged'])} vendor(s) flagged by at least one check. Sorted by how many checks agree, then by amount.", room=0.16)
                pdf.table([("Vendor", LEFT + 0.008, "left", 36), ("Checks", 0.40, "right", 6), ("High-risk lines", 0.51, "right", 10), ("Line amount", 0.64, "right", 16),
                           ("High findings", 0.745, "right", 8), ("Exposure", 0.86, "right", 16), ("Risk", RIGHT - 0.008, "right", 7)],
                          [(item["vendor"], item["checks"], num(item["highLines"]), num(item["amount"], 2), num(item["highFindings"]), num(item["exposure"], 2),
                            "–" if item["risk"] is None else pct(item["risk"])) for item in o["vendors"]["list"][:15]])

            if o["quality"]:
                files = o["quality"]["list"][:10]
                pdf.heading("Data quality", f"Latest analysis of every file, lowest score first ({num(len(files))} of {num(o['quality']['files'])} shown). 100 = no problem found.", room=0.2)
                pdf.bars("Quality score before cleaning", [(item["name"], item["before"], f"{item['before']:.1f}", None) for item in files], BLUE, full=100)

            pdf.heading("How to read this report", room=0.16)
            for item in LIMITS:
                pdf.paragraph(item, dot=MUTED, width=134, size=8.5)
            pdf.paragraph(f"Created by {author} on {day(o['generatedAt'])} with AuditLens AI. The Excel workbook has the longer lists.", MUTED, 8.5)
            pdf.close_page()
            info = pdf.book.infodict()
            info["Title"], info["Author"], info["Creator"] = title, author, "AuditLens AI"
        finally:
            plt.close("all")
            pdf.book.close()
    return pdf.pages


# ----------------------------------------------------------------------------- Excel

def _chart(sheet, title, first_row, count, name_column, value_column, anchor):
    chart = BarChart()
    chart.type, chart.style, chart.title, chart.legend = "bar", 10, title, None
    chart.add_data(Reference(sheet, min_col=value_column, min_row=first_row, max_row=first_row + count - 1))
    chart.set_categories(Reference(sheet, min_col=name_column, min_row=first_row, max_row=first_row + count - 1))
    chart.series[0].graphicalProperties.solidFill = GREEN[1:]
    chart.y_axis.delete = chart.x_axis.delete = False
    chart.x_axis.scaling.orientation = "maxMin"
    chart.y_axis.numFmt, chart.y_axis.majorGridlines = "#,##0", None
    chart.gapWidth, chart.width, chart.height = 60, 20, max(6, 0.75 * count + 2.5)
    sheet.add_chart(chart, anchor)


def write_excel(path, o, title, author):
    company, currency, audit, risk, quality = o["company"], o["company"]["currency"], o["audit"], o["risk"], o["quality"]
    book = Workbook()
    sheet = book.active
    sheet.title = "Summary"
    sheet["A1"], sheet["A1"].font = title, TITLE
    sheet["A2"] = f"{company['name']} · {o['period']['label']} · created {day(o['generatedAt'])} by {author}"
    row = _table(sheet, [
        ["Files in the library", o["library"]["files"]], ["Rows in the library", o["library"]["rows"]],
        ["Average data quality (0-100, before cleaning)", quality and quality["averageBefore"]], ["Files analysed", quality["files"] if quality else 0],
        ["Audit findings (latest audit)", audit and audit["findings"]["total"]], ["High-severity findings still open", audit and audit["openHigh"]],
        [f"Potential exposure, all findings ({currency})", audit and audit["exposure"]], [f"Potential exposure still open ({currency})", audit and audit["openExposure"]],
        ["Invoice lines scored (latest file)", risk and risk["rows"]], ["High-risk lines", risk and risk["bands"]["high"]], [f"Amount on high-risk lines ({currency})", risk and risk["amount"]],
        [f"Verified savings ({currency})", o["savings"]["amount"]], ["Vendors flagged by at least one check", o["vendors"]["flagged"]],
    ], ["Measure", "Value"], start_row=4)
    row = _table(sheet, [[{"high": "Act first", "medium": "Review", "low": "In order"}[item["level"]], item["text"]] for item in o["messages"]], ["Priority", "What needs attention"], start_row=row)
    sheet.cell(row=row, column=1, value="How to read this report").font = BOLD
    for n, item in enumerate(LIMITS, start=1):
        sheet.cell(row=row + n, column=1, value=f"• {item}")
    sheet.column_dimensions["A"].width, sheet.column_dimensions["B"].width = 50, 100
    for cells in sheet.iter_rows(min_row=5, max_row=17, min_col=2, max_col=2):
        cells[0].alignment = Alignment(horizontal="left")

    if audit:
        sheet = book.create_sheet("Audit findings")
        row = _table(sheet, [[item["label"], item["severity"], item["count"], item["closed"], item["exposure"]] for item in audit["byCheck"]],
                     ["Check", "Severity", "Findings", "Closed", f"Exposure ({currency})"], title=f"Latest audit, {day(audit['at'])}: findings by check")
        if audit["byCheck"]:
            _chart(sheet, "Findings by check", 3, len(audit["byCheck"]), 1, 3, "J2")
        _table(sheet, [[item["label"], item["severity"], item["status"], item["vendor"], item["exposure"], item["reference"], item["message"], item["id"]] for item in audit["largest"]],
               ["Finding", "Severity", "Status", "Vendor", f"Exposure ({currency})", "Reference", "What was found", "Id"], start_row=row, title="Largest open findings")
        _widths(sheet, 46)
        sheet = book.create_sheet("Audit history")
        _table(sheet, [[day(item["at"]), item["findings"], item["exposure"], item["saved"]] for item in audit["history"]],
               ["Audit date", "Findings", f"Potential exposure ({currency})", f"Verified savings ({currency})"], title="Audits in the period (do not add them up: they can cover the same invoices)")
        _widths(sheet, 40)
        sheet.column_dimensions["A"].width = 16
    if risk:
        sheet = book.create_sheet("Risky invoice lines")
        _table(sheet, [[item["rank"], item["score"], item["vendor"], item["invoice"], item["item"], item["date"], item["amount"], item["row"], "; ".join(item["reasons"])] for item in risk["top"]],
               ["Rank", "Risk", "Vendor", "Invoice", "Item", "Date", f"Amount ({currency})", "File row", "Why"], title=f"{risk['label']}: riskiest lines of {risk['file']}")
        _widths(sheet, 60)
        sheet.column_dimensions["A"].width = 8
        for cells in sheet.iter_rows(min_row=3, min_col=2, max_col=2):
            cells[0].number_format = "0.0%"
    if o["vendors"]["list"]:
        sheet = book.create_sheet("Vendors to watch")
        shown = o["vendors"]["list"]
        _table(sheet, [[item["vendor"], item["code"], item["status"], item["checks"], item["highLines"], item["amount"], item["highFindings"], item["exposure"], item["risk"]] for item in shown],
               ["Vendor", "Code", "Status", "Checks that agree", "High-risk lines", f"Amount on them ({currency})", "High findings", f"Exposure ({currency})", "Vendor risk"],
               title="Vendors flagged by at least one check")
        for cells in sheet.iter_rows(min_row=3, min_col=9, max_col=9):
            cells[0].number_format = "0.0%"
        _widths(sheet, 40)
        sheet.column_dimensions["A"].width = 38
        if any(item["highLines"] for item in shown[:10]):
            _chart(sheet, "High-risk invoice lines", 3, min(10, len(shown)), 1, 5, "K2")
    if quality:
        sheet = book.create_sheet("Data quality")
        _table(sheet, [[item["name"], item["before"], item["after"], item["grade"], item["rowHealth"], item["rows"], item["serious"], day(item["at"])] for item in quality["list"]],
               ["File", "Score before", "Score after cleaning", "Grade", "Rows without problems (%)", "Rows", "Serious issues", "Analysed"], title="Latest analysis of every file, lowest score first")
        _widths(sheet, 46)
        _chart(sheet, "Quality score before cleaning", 3, min(12, len(quality["list"])), 1, 2, "J2")
    for sheet in book.worksheets:
        sheet.sheet_view.showGridLines = False
        for cells in sheet.iter_rows():
            for cell in cells:
                if isinstance(cell.value, float) and cell.number_format == "General":
                    cell.number_format = "#,##0.00"
        for column in ("G", "I") if sheet.title in ("Audit findings", "Risky invoice lines") else ():
            for cell in sheet[column][2:]:
                if isinstance(cell.value, str):
                    cell.alignment = Alignment(wrap_text=True, vertical="top")
    book.properties.title, book.properties.creator = title, author
    book.save(path)
    return book.sheetnames


def build(request):
    overview = request.get("overview")
    if not overview or not request.get("pdf_path") or not request.get("xlsx_path"):
        raise ValueError("The report needs the overview and two file paths.")
    if not overview.get("hasData"):
        raise ValueError("There is nothing to report in this period.")
    title, author = str(request.get("title") or "Management report"), str(request.get("author") or "AuditLens AI")
    return {"pages": write_pdf(request["pdf_path"], overview, title, author), "sheets": write_excel(request["xlsx_path"], overview, title, author)}
