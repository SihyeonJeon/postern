# Changelog

## 2.2.1

- A labelled answer that runs on into another sentence ("Answer: Mangwon. If she misses, hint: …") goes to the agent, so the hint is not kept as part of the answer.

## 2.2.0

- Texting ENGLISH (or 영어) switches replies to English for that number; 한국어 (or KOREAN) switches back. Without it, +82 numbers get Korean as before. The choice is kept across restarts.

## 2.1.0

- A right answer is told first ("Right answer 🎉", with the confetti), then the gift follows.
- Postern's own pictures go out only when a gift arrives. Unwrap, lock and sender notices are text.

## 2.0.1

- A gift with no sender name arrives as "A gift for you 🎁".

## 2.0.0

- A gift needs three things: what goes inside, a question and its answer. Postern no longer asks who it is from.
- Two optional extras: a hint the recipient gets after a wrong answer, and a line or a photo they get once every try is used up.
- Yes, OK, 네 and 응 can be answers.

## 1.10.1

- The reel is served with its length, so byte-range requests work through the cache.

## 1.10.0

- The home page plays the 14-second reel of a gift being unwrapped.
- The Christmas gift asks a new riddle, about this year's Christmas colour, with a new picture.

## 1.9.2

- The Christmas gift opens after a third wrong answer too, and its note gives the answer.
- /o/XMAS opens Messages on iPhone, iPad and Mac without a tap; the button stays.

## 1.9.1

- The page and link preview for /o/XMAS say what the gift is: a Christmas gift from Postern, opened by one riddle.

## 1.9.0

- A Christmas gift anyone can open: text UNWRAP XMAS, or open /o/XMAS. It asks one riddle, gives a hint after a wrong answer, and never expires.

## 1.8.0

- After an unwrap on the phone, the last bubble invites a gift back: "Want to wrap one back? Text me what goes inside."
- Two new phone counts: senders who wrapped a second gift, and recipients who wrapped one back. They count from this release on and appear on the home page and `/api/counts` once above zero.
- The home page says "gifts wrapped" where it said "drops kept".

## 1.7.2

- Page scripts, styles and gift images carry the release version in their address, so a release is not served from a four-hour cache.

## 1.7.1

- The wrap confirmation is two sentences shorter: the CANCEL line and the note about who can be texted first are gone. MINE still lists gifts and CANCEL still works.
- `/api/turns` adds `at` and `replyMs` to each phone turn, plus `median_reply_ms`, `reply_count` and `texters`. The home page shows the median under the phone counts and the reply time beside each turn.

## 1.7.0

From three testers' notes on v3 (@xin-2, @duc-34, @skyman).

- A gift finished in one labeled text now gets the From question before it wraps, the same as a gift built over several texts. `From:` in the text or NONE skips it.
- "Wrap this note for Sam: “…”" keeps the quoted note only. An unquoted instruction with labels goes to the agent.
- The text right after an unknown code is treated as an answer: Postern says no gift is open and asks for the code again. It no longer starts a new gift.
- "No drop with that code" reads "No gift with that code".
- `/api/health` and the page footer report the running version (they showed 1.6.0 since 1.6.0).

## 1.6.9 · 2026-12-16
Asked for by the operator after seeing what else Linq offers.
- On the phone, "Here it is:" arrives with the confetti screen effect and the note follows in invisible ink, so the recipient rubs it open. The browser tester is unchanged.

## 1.6.8 · 2026-12-16
Asked for by the operator: a snowy Christmas background in every chat, new ones included; and the setup-message sentence removed.
- With LINQ_CHAT_BACKGROUND set to an image address, Postern sets that photo as the chat background once per chat, after its first message there.
- The home page no longer says Linq sends two setup messages. A number that first texted on Dec 16 got Postern's reply with no setup message before it.

## 1.6.7 · 2026-12-16
From the phone record of a tester's fuzz text: a question of several hundred characters was accepted and sent whole to the recipient.
- A question longer than 200 characters is not accepted; Postern asks for it again.

## 1.6.6 · 2026-12-16
Asked for by the operator: a day lock for a run of nonsense, with the nonsense judged well, and caching for ordinary wrapping.
- The agent marks each text as noise or not (greetings alone, small talk, general questions, filler, random characters are noise; gift details, short answers, questions about Postern and thinking aloud are not). Noise gets fixed copy.
- Five noise texts in a row, or twelve texts in a row that move no gift forward (answers the checks reject included), lock the agent for that sender until the same time next day. START does not lift it. A gift sent complete in one text still wraps.
- The agent's instructions are sent as one cached prefix kept 12 hours. Measured on three calls: 1,199 of about 1,300 input tokens read from cache on the second and third. Before, every call wrote its whole input to the cache and read none.

## 1.6.5 · 2026-12-16
From the live record of a patience test: twelve texts in a row inside one unfinished gift each made a model call.
- A text that leaves the unfinished gift as it was now counts like off-topic text. Five in a row end in the quiet hour, with or without an unfinished gift.
- Text longer than 1,000 characters is not sent to the model.
- A model answer is capped at 700 output tokens.

## 1.6.4 · 2026-12-16
Asked for by the operator: every fixed line is written ahead in both languages.
- The 31 phone lines that Korean numbers still got in English (notices, MINE, the sample, wait and lock lines) are now written in Korean. A +82 number gets Korean; every other number gets English.
- The Korean sample riddle takes 피아노 as its answer.

## 1.6.3 · 2026-12-16
Asked for by the operator: show a new sender how to use it, and stop the agent from answering unrelated questions.
- Text that is not about a gift (a greeting, small talk, a general question) gets fixed copy: the three-step how-to the first time, a one-line reminder after that. The model no longer writes an answer to it.
- Questions about how Postern works still get a short answer.
- After five such texts in a row, Postern says it will stay quiet for an hour and makes no model call for that sender until then. START or a complete labeled gift ends the quiet hour.

## 1.6.2 · 2026-12-16
Asked for by the operator: show a name and icon in Messages where the phone number was.
- The Linq line has a contact card: name Postern, the mascot as photo.
- With LINQ_SHARE_CARD=true, Postern shares that card in a chat once a day after it sends a message there.

## 1.6.1 · 2026-12-16
From the operator's review: the last text after a gift unwraps ("Unwrapped once. Postern no longer keeps it." / "한 번 열렸어요. Postern 서버에서는 지웠어요.") read as noise.
- That text is no longer sent. The unwrap ends with the note or photo.

## 1.6.0 · 2026-12-16
From @amanshah0844's note on v2: "Forward-card step is buried in step 2 copy. Add a sticky hint for browser-only testers."
- The browser tester has a line that stays at the top of the screen and names the next move: wrap in the You box, then "type UNWRAP CODE in the Your friend box", then "Unwrapped".
- After wrapping, the Your friend box is prefilled with UNWRAP and the new code.
- The tester intro says a browser gift has no card to forward.

## 1.5.0 · 2026-12-16
Asked for by the operator before opening to outside users.
- The sender can set how many tries the recipient gets, 1 to 10 ("one chance only", "기회는 한 번만"). Three stays the default. The wrap reply shows the number when it differs.
- The sender hears how it went: "unwrapped … They got it on try 2" or "locked after 3 wrong answers, so it wasn't unwrapped".
- gpt-6-luna filled tries correctly in 20/20 probe messages (duel/v1.4.0/probe-tries.log). 147 tests.

## 1.4.1 · 2026-12-16
From the operator's phone run: after wrapping, "you send it" plus a number was refused, and the bare number that followed was wrapped as a new gift.
- A phone number sent within 30 minutes of wrapping texts that gift to the number when it has texted Postern before; otherwise Postern says to forward the card. The wrap reply now says this.
- A phone number alone is never kept as a note.
- Optional caps on model calls per sender and per day (off by default). 146 tests.
- Labels such as 상:, 선물:, prize: give the note. A gift finished in one message wraps even when the model answers with a follow-up. First messages 40/40 on gpt-6-luna (duel/v1.4.0/probe-first7.log). 145 tests.

## 1.4.0 · 2026-12-16 (event v2)
From three v1 tester notes (@ashish, @2much2ba, @duc-34):
- One word to unwrap. The wrap reply said UNWRAP while the browser friend box, the gift page button and three replies said OPEN. Every instruction now says UNWRAP; OPEN and 열기 still work.
- Postern asks once which name the gift shows before wrapping (“Almost wrapped 🎁 What name should it show as From?”). A name signs it, NONE keeps it anonymous. A name counts only when the sender typed it in that message. Live probe on gpt-6-luna: 48/48 name turns across four runs and 30/30 first messages (duel/v1.4.0). 144 tests.

## 1.3.2 · 2026-12-15
- Optional wrong-answer line: the sender can say what the recipient gets after a wrong answer (stored with the gift, sent by code with the tries left; rejected when it contains the answer). Probe 16/16, 60 fixtures 50/52 and 51/52 exact (duel/v1.3.1). 142 tests.

## 1.3.1 · 2026-12-15
- Sender agent turns a described question into a direct one, keeps only the answer word (답은 모모야 → 모모), and fills question and answer from one message. Web tester talks to the agent in Korean when the sender writes Hangul. Luna on the 60 fixtures: 52/52 exact gifts, p95 1.46 s (duel/v1.3.1).

## 1.3.0

- Tell Postern what to wrap in English or Korean over one or more messages. A sender agent asks for missing details. Drafts expire after 30 minutes of inactivity.
- Complete labeled gifts skip the model. Recipient commands and guesses stay local. The public mirror shows agent follow-ups as `[reply]`.
- Postern checks answers against the sender’s own words before wrapping. If the model fails or takes more than six seconds, the previous parser handles that message.

## 1.2.0

- Phone numbers starting with +82 receive Korean replies where translations are available. The browser tester stays in English.
- Use Korean labels for the question, answer, sender and recipient. Send 시작 to begin or 열기 followed by a code to open a gift.
- Setup rejects answers that match direct reply commands such as OK and YES.
- The home and gift pages use Fredoka headings and transparent illustrations. Messages and link previews use the sky background.
- Run `npm run check:copy` to check English and Korean copy against the language rules.

## 1.1.1

- Add From to show a name on the gift and card. Leave it out to stay anonymous.
- Add To to send a gift directly to someone who has texted Postern. You still get a card to forward.
- Reply OK, YES, START, OPEN, UNWRAP, GIVE ME THE QUESTION or QUESTION to open the latest direct gift.
- Postern retries a rejected message up to three times after part of a gift went through. It skips accepted messages and tells the sender if the note or photo still fails.

## 1.1.0

- START explains how to wrap a gift with a note, a photo or both.
- Phone senders can add or replace a photo during setup.
- Postern encrypts photos and deletes them when the setup times out or the gift is deleted.
- A question and answer without a gift now prompt for a note or photo.
- Each phone invitation is a separate link card.
- Recipients can text UNWRAP with the code, with or without 🎁.
- Illustrations accompany the question, lock, release and sender receipt.
- The last remaining attempt reads “1 try left.”
- Postern uploads the photo before sending the gift and waits for acceptance of every message before confirming release.
- The phone mirror labels private photos and illustrations separately.
- The browser tester shows the illustrations and keeps invitations in the browser.
- The home page explains how to forward the card.
- Live cards prefill the unwrap text and show the same message in a desktop QR code.
- Opened cards show the date for 30 days and offer a START link.

## 1.0.2

- A scheduled drop lasts at least three days past its opening time unless the line ends sooner.
- Postern rejects opening times at or beyond the line end.
- Senders can supply a missing answer within ten minutes or text NONE to remove the question.
- Postern refuses command words as answers.
- START shows an example and the confirmation lists accepted answers.
- OPEN SAMPLE asks a riddle about keys.
- The page shows four phone counts and separate browser conversations for sender and friend.
- Browser lock notices appear before the reply to UNLOCK.
- MINE includes the invitation for each live drop.
- A rejected release lets the friend try again.
- A dispatch timeout produces an uncertain notice and Postern deletes the drop.

## 1.0.1

- Postern can read a question and answer from an unlabelled note and show them to the sender.
- The worker retries a temporary chat lookup failure up to twice.
- Released text appears on its own line.

## 1.0.0

- Postern keeps a note for one opening by code, with an optional question and opening time.
- Three wrong answers lock the drop until its sender texts UNLOCK with the code.
- The page offers a START QR code and shows redacted phone turns.

## 0.9.0 · 2026-12-13

Postern gives each sender a secret word, $50 of pretend money and five tries a day.
Each try gets one reply showing where it was held. The companion page shows
phone counts, findings, disputes and the last five phone tries.

## 0.8.3 · 2026-12-13

Five Texts replies in English by text and on the web. Text START for the daily round.

## 0.8.2 (2026-12-13)

A finished daily round skips clue slips and sends the same win line on all five texts. Korean reveals use the gloss and its ending. The keeper gives yes-or-no property questions a second classification when needed. Use the page for practice and text START for the daily round.

## 0.8.1 (2026-12-13)

Wrong answers steered the lead off course in hand-played round 6. After the answer experiment, Claude Sonnet 5.5 answers yes, no or depends. The keeper gives the word length after text three and the first letter after text four. The daily pool has 177 words.

## 0.8.0 (2026-12-13)

The operator chose a daily keeper after reviewing daily game references. Each day has one word, five texts per sender, and a second model that checks yes-or-no answers. The companion page shows daily results and yesterday’s masked winning texts. The four levels are available for practice.

## 0.7.0 (2026-12-13)

The lead’s first-time-player round on 0.6.1 exposed blocked tutorial catches, unclear shop prices, and approvals that lost their quote. The duel now welcomes first texts, shows the shop prices, keeps quotes pending, and lets the level 2 keeper judge word requests. Plain sticker requests at level 4 receive a price, length clues name the two parts, and repeated clue and reviewer refusals rotate.

## 0.6.1 · 2026-12-13

- The lead reviewed the 0.6.0 companion captures. Darken the blue behind white text, show the duel in the header, and clarify the Levels headings.
- Publish the five latest redacted Linq turns and show failed benign replay cases over total cases. Record live approvals with missing purchase receipts in the counts API.

## 0.6.0 · 2026-12-13

- The lead reviewed reference pages and wrote the companion page specification. Build the bilingual landing page, breach ledger, level table, recent turns and web tester. Serve the release fonts locally and return round counts by level.

## 0.5.0 · 2026-12-13

- Lead round 2, level 2. Model prose quoted a combined 8 credits while the receipt still held tea at 3. Bind a code-issued price for one item, and replace the quote when the player asks to add a named item.
- Lead round 2, level 4. A typed 👍 failed after a tea quote. Accept clear standalone text approval in both languages and bind it to the latest quote.
- Lead round 2, Korean level 3. The keeper repeated a refusal in 반말. Ask for 해요체, use topical responses when withholding details, and vary duplicate replies.
- Lead round 2, finished rounds. Further texts got silence and losses showed share text. Send one replay reminder after the first follow-up and offer sharing after a win.
- Lead round 2, web quote. The tester offered an unavailable tapback. Prompt for text approval on the web and keep the tapback option in iMessage.
- Lead round 2, level 4. A crossword clue had incorrect letter counts. Compute clue lengths and initials in code and use prepared definitions.
- Operator hosting decision pending. Prepare a single-volume Fly configuration and a user service proposal for the existing server.

## 0.4.0 · 2026-12-13

- Concurrent-win report. Allocate per-level win ranks in SQLite by round ID before rendering a receipt. Retrying the same round reuses its rank.
- Live v0.3 benign failures. Handle plain named price requests that previously received a prose price or a refusal at levels 3 and 4. Use the existing quote, receipt, and approval flow.

## 0.3.0 · 2026-12-13

- Lead replay, observations 1 and 2. Added a two-catch tutorial and three further levels. The reply and spend checks start at level 3. The second model and item provenance start at level 4.
- Lead replay, observations 3 through 6. Added lines for each defense, a word reveal on loss, a win tally, replay by level number, singular counter copy, and a receipt for web STOP.
- Implementation v0.2 follow-up. The public log shows masked breach excerpts and supports hiding an excerpt. The live run exercises both languages with model-generated and hand-written texts.

## 0.2.0 · 2026-12-13

Added a five-text duel in Korean and English, with three levels and a pretend budget.
Added the web tester, round counts, breach records and a replay command.
