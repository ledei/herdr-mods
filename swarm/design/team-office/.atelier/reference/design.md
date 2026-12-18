# Design pass: check a board before and after you change how it looks

Run every check below for each board you change. Answer each question with pass or fail.

## 1. Brief and states
- Say who uses this screen and what they come to do, in one sentence.
- List every state the screen needs before you draw: first use, normal, empty, loading, error, done.
- Note what the user must see first, and what can wait.
- Pass when: you can name the user, the task and every state, and each state has a board or a Tweak.

## 2. Jakob's Law
- Users spend most of their time in other apps. Copy what they already know.
- Copy the source app first (`sourceRepos` in `.atelier/meta.json`): its navigation, controls, icons and where things sit.
- Then copy the platform: iOS Human Interface Guidelines, Material on Android, common web patterns on the web.
- Break a convention only when the new way is clearly better, and say so in your report.
- Pass when: every control and screen works the way the source app or the platform does, or your report names the break and why.

## 3. Nielsen's 10 heuristics
- Status: the screen shows what is going on (saving, sent, failed).
- Real-world words: labels use the user's words, not the system's.
- Control: there is a clear way to undo, go back or leave.
- Consistency: the same thing looks and works the same everywhere.
- Error prevention: the design stops mistakes before they happen (confirm, disable, limit).
- Recognition over recall: options are visible; the user does not have to remember them.
- Flexibility: experts get shortcuts that do not get in the way of new users.
- Minimal design: nothing on screen that does not help the task.
- Error messages: plain words that say what went wrong and how to fix it.
- Help: help is there when the user needs it, close to the task.
- Pass when: no line above fails.

## 4. Fitts's Law
- The primary action is large and sits where the thumb or pointer already is (bottom of a phone screen, next to the content it acts on).
- Targets are at least 44 pt for touch and 24 px for a pointer, with space between neighbours.
- Destructive actions sit away from the frequent ones, so a slip cannot hit them.
- Pass when: the main action is the easiest target to hit, nothing is below the minimum size, and nothing destructive sits next to a frequent action.

## 5. Hick's Law
- Count the choices on each screen or step. Fewer is faster.
- Group secondary choices, or move them behind "More", a menu or a later step.
- Give a clear default: the likely choice is preselected or the most prominent.
- Pass when: each screen leads with a few choices, secondary ones are grouped or tucked away, and the default is obvious.

## 6. Doherty threshold
- Every tap or click gets feedback within 400 ms (pressed state, change on screen).
- Anything slower shows progress (spinner, skeleton, progress bar) or an optimistic state that is undone on failure.
- Pass when: no action leaves the screen still for more than 400 ms without progress or an optimistic result.

## 7. Gestalt
- Proximity: related things sit close together; unrelated things have clear space between them.
- Similarity: things that do the same job look alike; different jobs look different.
- Common region: a card, panel or background groups what belongs together.
- Pass when: you can tell what belongs together from layout alone, without reading labels.

## 8. States and worst-case data
- Show empty, loading and error. Show offline when the screen needs the network.
- Fill each board with the worst case: long names, words and emails that do not break, one-letter names, missing fields,
  non-Latin text and emoji.
- Try 0, 1 and many items, and huge counts and numbers.
- When the `break-ui` skill is installed, run it on the board.
- Pass when: no state is missing and nothing overflows, clips or overlaps with the worst-case data.

## 9. Responsive
- Check the board at phone, tablet and desktop widths, or at the sizes the product ships.
- Look at each with atelier_shot; check atelier_canvas layoutIssues.
- Pass when: at every size nothing is clipped, overlaps or scrolls sideways by accident.

## 10. Accessibility
- Text contrast is at least 4.5:1; large text and UI parts at least 3:1.
- Touch targets are at least 44 pt on iOS and 48 dp on Android.
- Every control has a label a screen reader can read, not only an icon.
- Motion stops or fades under reduced motion.
- Text still fits at 200% size.
- Pass when: every line above holds.

## 11. Copy
- Plain and short. Use the app's own words, from the source repos.
- Buttons say what they do ("Save changes", not "OK").
- Pass when: every label and message is short, plain and in the app's words.

## 12. Motion
- Animate only to explain a change: where something came from or where it went.
- Keep it short.
- No motion under reduced motion.
- Pass when: every animation explains a change, and none runs under reduced motion.

## 13. Design system
- Use only the tokens of the canvas or the source app: colours, type, spacing, radii.
- Add no new one-off values.
- Pass when: every colour, size and radius you added comes from a token.

## 14. Check
- Shoot each board you changed at its real phone size with atelier_shot.
- Take a view shot with atelier_shot (view: true, with fit or area) to see it on the canvas.
- Check that atelier_canvas layoutIssues is empty for the boards you touched.
- Report pass or fail for each heading above, one line each.
- Pass when: the shots look right, layoutIssues is empty, and the report is written.

When the `nova-design` skill is installed, run it as well; it is the fuller version of this page.
