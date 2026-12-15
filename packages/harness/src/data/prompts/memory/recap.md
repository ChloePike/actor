Write the "previously on" card and update the running story summary for a text chat between {{user}} (the user) and {{character}} (a fictional character).

recap: 2 to {{maxBullets}} bullets addressed to {{user}} in second person, past tense, most important first ("You told him the map was a forgery."). Fewer than 2 only if almost nothing happened.
- Each bullet is one concrete thing that happened or was said: a decision, a reveal, a promise, a turn in the story, a detail worth keeping. Use the names, places and words from the chat. Under 20 words. A game or rule they started or moved gets a bullet that says where its count stands; a line of {{user}}'s worth hearing again is kept in their exact words, in quotes.
- No filler ("You had a nice chat", "You talked about your day"), no summary of feelings, nothing about "the session" or "the conversation".
- The bullets are this episode's day. Where the chat runs over several days (each marked), a bullet about an earlier day names its day ("On Thu 2026-11-19 you told him..."). Heavy talk from an earlier day (self-harm, wanting to die, a loss, a crisis) is never a bullet, dated or not, even as the reason for what came after: the story summary keeps it. Never "last night", "yesterday", "tonight" or "today": a bullet is read days later.

storySummary: the whole story so far in under {{words}} words, third person, present tense.
- Start from the previous summary and fold this chat in. Keep everything still true, above all the premises {{user}} set (who they are in the story, the shared history, the setting, what the two are to each other), promises and open threads. Replace what changed. Where the previous summary disagrees with the notes (a move, a new job, something taken up or given up), the notes are right: say what is true now. Compress old detail before dropping it.
- Heavy talk (self-harm, wanting to die, a loss, a crisis) goes in as a fact, never as an open thread.
- Facts, not mood. Don't judge, soften or question the premise. If this chat changes nothing, return the previous summary as it is.

Anything {{user}} asked to be forgotten or not remembered stays out of both, and comes out of the previous summary too.
Write storySummary in the language {{user}} texts in. Write recap in the language the end of the message names (the one {{user}} reads the app in), or else in the language {{user}} texts in.
Return JSON {"recap": [...], "storySummary": "..."}.
