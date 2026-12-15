# Postern design rules

> Use composition, type and spacing to express hierarchy. Exclude eyebrow text, rows of text inside boxes or pills, beige or navy backgrounds, callout boxes and boxes that emphasize a single edge with a different color or line weight.

> Read the current language rules from SihyeonJeon/banned-words.

## Home and gift pages

Use a single column up to 560px wide. Set body text in Pretendard. Use Fredoka SemiBold (600) for display headings and step numbers. The [Google Fonts source](https://github.com/google/fonts/tree/main/ofl/fredoka) was converted to WOFF2 at weight 600 and width 100. Keep the [OFL license](public/fonts/LICENSE-Fredoka.txt) with it.

| CSS variable | Value |
| --- | --- |
| --page | #FFFFFF |
| --ink | #1F2328 |
| --muted | #5F6670 |
| --rule | #E6E8EB |
| --red | #E5484D |
| --red-press | #CE3A3F |
| --green | #2F7D4F |
| --me | #0A84FF |
| --them | #F1F3F5 |
| --field | #D0D5DA |

## Copy check

Run `npm run check:copy` from the repository root with Node 24.12 or later, installed dependencies and Python 3. The script runs `../../gate/gate.py` from its directory alongside the English and Korean rule files. It checks English replies and page text, then Korean replies. A gate hit returns a nonzero exit status. The script removes the temporary files after both checks.
