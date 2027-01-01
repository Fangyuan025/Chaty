# Changelog

## v2.5.0 — Center stage (2026-12-30)

### One box, in the middle of the page

- **A new conversation opens on the message box.** It stands in the middle of
  the page, under the greeting, with what to begin with below it, and goes down
  to the foot of the window as the first message is sent. Chat, Code, the image
  studio and the music studio all begin this way.
- **What goes with a message is in the box.** Thinking, web search, the
  knowledge base, how hard Code thinks and what it may do, a picture's size and
  a song's length, the microphone, the context ring and Send are one row at the
  box's foot, where they were spread over it, beside it and on a line below it.
  Reference pictures and the kind of song are inside it as well. A click
  anywhere in the box is a click on the text.
- **How deep a model thinks is folded to the level in force**, in chat beside
  the +, where it was in the menu behind it, and in Code beside the permission
  mode. A click on it, or ⌘⇧E (Ctrl+Shift+E), opens what there is to pick: the
  model's own levels where it has them; for another, on or off in chat, and off,
  normal or deep in Code. A model that only thinks says so, and one that cannot
  has no button. The pointer, a number, or the arrows and Enter pick one.
- **What is offered is what the model does.** Muse Glimmer has four levels and
  no way not to think: "off" ran it at its deepest, and is not to be had now;
  its titles and search words are written at its lowest. The Instruct and Coder
  releases of Qwen3 were offered thinking, which they do not do.
- **What a reply thought stays on it.** Turning thinking off took the thoughts
  off every reply above, and left one that was thinking blank.
- **A picture you attach is shown as a picture**, large enough to tell which it
  is, in chat and in Code. In the conversation it stands over your words, larger
  than it was, and not in a frame with them.
- **A menu stays in the window.** In a small one, the menus of the box open to
  the side that has room for them, and scroll if neither has.

### Pages of their own

- **Deep Research, the report on a knowledge base and the design canvas are
  pages now**, in the conversation's place, where they lay over it with its
  words showing past their edges. The arrow in the top row, or Esc, goes back to
  the conversation, to the line it was read to.
- **Deep Research begins as a conversation does**, with the box in the middle of
  the page and what to begin with below it, and its report comes in as a reply
  does. It is in the + menu, under Web.
- **The page you design has the whole height of the window.** Beside it is the
  talk about it, its code, what changed and the console, one switch for all
  four, with the message box below. In a small window every button can be
  reached. Full screen is gone: the canvas fills the window, and more so with
  the sidebar folded.
- **They take less work.** With a long conversation open, a report took 0.9
  seconds of the window's time from start to end, where it took 2, and typing
  its topic a quarter of what it did: the conversation is no longer kept up
  behind them.
- **Nothing acts behind them.** Searching in the conversation, stepping through
  your questions, and Enter and Esc for what Code asks went to what was covered.

### The canvas: said first, then done

- **A change is a plan before it is code.** Say what you want of the page, and
  the model answers in a few lines what it is going to change. Press Enter to
  have it done, say what should be different, or leave it. "Plan first" in the
  message box turns this off, and a change is made at once.
- **The talk stays beside the page**: what you asked, the plan you agreed to and
  the version that came of it, each a click away, with how many lines it
  changed. Go on from any of them. What you asked for before is told to the
  model, so that one change does not take back another.
- **Changes land.** A part the model copied a little differently from the page,
  with other spaces or quotes, was not found, and the whole change was thrown
  away with it. Such parts are found now; one that is not is asked for once
  more, and what still could not be done is said. A section the model wrote
  out again with its change no longer stands on the page twice, and a model that
  makes the same change over and over is stopped. A page that was cut short, or
  that leaves parts out with "the rest as before", no longer takes the place of
  yours, and a script the change broke is put right before you see it.
- **The code looks one way**, whether you read it, look at what changed, watch it
  being written or edit it yourself: the same size, colours and line numbers in
  the same place. ⌘S (Ctrl+S) saves what you edited.
- **The page does not blink.** A new version comes up where you had scrolled to,
  and shows the place that changed.
- **Elements you pick are named by their words**, stay picked while you type, and
  the model is given their source.
- A long error on the page is shown by its beginning, over two lines; it ran out
  of the window. All of it is in the console.

### Deep Research, made anew

- **Every report is kept.** The sidebar of Deep Research has its own sessions,
  to search, pin, rename and delete as conversations are, each with its reports,
  what was searched for them, their sources and what you typed and did not send.
  Reports were gone when Chaty was closed.
- **Ask about a report when it is written.** The answer comes from what was read
  for it, with its sources, and from one more search where that does not say.
  Ask for it shorter, as a table or in another language, and all of it is.
  Or have another report written in the same session: it goes on from the one
  above and does not look up again what is known.
- **It searches as a person does.** The topic is taken apart into questions, and
  each has short searches of its own. What is found missing after a round is
  shown to you above the searches made for it. It was put into the search engine
  as it was written, whole sentences of it, and found little.
- **It looks further, and wastes less.** A page that will not open gives its
  place to the next result, sites that let no program in are not asked again,
  and pages are read while the next search is made. The model is given the
  passages that answer the questions, where it had the beginning of each page,
  and a page about something near the topic comes after those that are about it.
- **You say when it is enough.** "Write now" ends the searching and writes from
  what has been read. A report you stop keeps what it found, and can be written
  from it later without searching again.
- **It goes on without you.** Go to a conversation, to Code or to another
  report: a line on the message box says it is still at work, and a notice with
  a button that opens the report says when it is done.
- **The report on your knowledge base is one of its sessions**, and you can go on
  asking about the files, with nothing searched on the web. Asked for again with
  the same files, the report you have opens.
- **Finding your way in a long one.** The title in the top row opens the parts of
  every report, ⌥↑ and ⌥↓ (Alt on Windows and Linux) step through them, and ⌘F
  (Ctrl+F) searches in them.
- **A report saves as a PDF at once**, laid out as it is on the page with its
  sources at the end, where it opened in the browser to be printed.
- **The number of a source opens its page**, in reports and in chat. Pointed at,
  it says which site it is as well, and it keeps to the line of the word it
  follows, where it could stand alone at the start of the next.

### Asked where you are looking

- **What Code asks stands on its message box**, not in a window over a blurred
  conversation: whether to run a command or change a file, a folder outside the
  workspace, a `sudo` password, a question of the model's. What led up to it can
  be read and scrolled while it waits.
- **Answer a question by typing**, in the box you always type in, or pick one of
  its answers by its number.
- **A file written anew shows what changes in it**, against the file as it is,
  where all of it was shown as added.
- **A long diff is what changed**, with three lines around it. The rest is
  folded into a line that says how many, and opens with a click.

### Where to begin

- **No model loaded: the ones you used last are on the page**, a click each,
  with others on this computer after them, in chat and in Code. "All models"
  opens the menu of all, and "Set up for me" stays below, and is in ⌘K now.
- **Only a model that is all there is offered.** One that lacks a part of its
  weights, or whose copy was cut short, is marked in the model menu with the
  files it lacks, and the store and "Set up for me" offer it for download,
  where they took it for installed.
- **Code lists the folders you worked in last**, under "Open workspace…".
- **The store opens on a model**, where the larger half of its window said to
  pick one.

### Easier to read

- **Chinese, Japanese and Korean replies are in one typeface.** Every English
  word and number among them stood out in a serif.
- **Code has colours of Chaty's own**, on a ground that follows the palette you
  use, warm or cool, dark or light. It is the default; the GitHub, Atom One,
  Monokai and Nord palettes are where they were, in Settings → Appearance.
- **Links in replies and reports are one colour**, and one that can be read by
  day too: the light blue of the dark theme was also used on white.
- **A line break in a table's cell is one.** Models write it as a tag, and the
  tag was shown. Raised and lowered figures, keys and marked words are drawn as
  well.
- **Below a reply there is less to look past**: its speed and length moved into
  the box, in a quieter grey.

### Pictures, on their own

- **The viewer is the picture and nothing else**, over a darkened window: the
  frame, the title and the bar are gone. ← and → go through the pictures of the
  conversation or the session.

### Smaller things

- A page asked for in Chinese comes out in Chinese in web design mode, and so in
  any language, whichever one the app is in; many models wrote it in English.
  What the mode tells the model is written anew: pages use nothing from outside,
  such as fonts that do not load everywhere, and a plain question is answered in
  words.
- While the knowledge base has the model read pictures and scanned pages, the
  model cannot be switched or ejected, which made the reading fail. You can
  still write to it meanwhile.
- Notices stand over the conversation, one under another, with a cross to close
  them. One stays while the pointer is on it, and what went wrong can be
  selected and copied; a click on it closed it.
- Menus, dialogs and panels are of one make, and darken the window behind them
  alike. In a right-click menu what deletes is red.
- The end of a conversation stays in view as the message box grows by a line.
- What you read stays in line with the message box: it moved a little to the left
  when it grew past the window and the scroll bar came in.
- A button's hint no longer lies over the menu it has opened.
- The line of a running turn, an attachment taken off and the bar of a loading
  model go smoothly, where they were gone in one frame.
- What Muse Glimmer writes to a tool in Code stays out of its message: a page it
  was writing could stand there whole, next to the card that counted its lines.
  Such a call that comes out broken is sent back to it, where the turn ended
  there, and the files it wrote make room when the context fills.
- While a model writes a file in Code, what it says first comes in as it is
  said, and the line names the file from the moment it says it is writing one:
  with a slow model it said "Writing" and nothing else for seconds at a time.
- The lines of a file being written are counted as they come also where the
  model writes its call in a way of its own: with a marker wrong, or with no
  quotes around the file, as Gemma does at times, where the count stood at
  nothing until the file was done. A change that names its file last is named
  by the text it replaces, if one file read in the turn has it.
- A small file attached in Code could be read so fast that it was dropped with
  nothing said.
- The line over Code's folded steps also names questions asked, skills used and
  things remembered.
- One Stop for a picture or a song being made: the message box's.
- "Set up for me" shows each build's size whole, and what it says of the models
  is in Portuguese too.
- The knowledge base's list is a list, with what adds documents on one side and
  what is made of them on the other.
- In the settings, the numbers of the sliders are in one column at the right,
  and in a narrow window a row's control goes under its words where it squeezed
  them.
- A changed line keeps its colour to its end when a diff is scrolled sideways.
- The microphone turns red while it records and does not pulse any more.
- A model that lacks a file says "Incomplete", where it had an orange "!".
- In a narrow window Code's model menu keeps its name with no folder open; it
  was cut down to one letter.
- In the smallest window on Windows and Linux, Code's top row left half of the
  close button outside and no room for the model's name.
- The loaded model's size and Code's word for its background jobs are in the top
  row where there is room for them; they could stay away in a wide window.
- `/think deep` picks the deepest level of a model that has levels of its own;
  on those it did nothing.
- Screen readers and the system's fonts are told which language the app is in;
  it said English in all three.

## v2.4.9 — Straight to it (2026-12-28)

### The first word comes sooner, and Stop stops

- **A new conversation starts at once.** What each new one begins with — Code
  mode's instructions and tools, or the system prompt in chat — was read again
  from its first word every time. It is now read once, while the model has
  nothing else to do after it loads, and each new conversation goes on from a
  copy of it. The first word of a new Code session came after 0.6 seconds
  instead of 6.5 on Qwen3.5 9B, and after 0.9 instead of 17.7 on Qwen3.8 27B
  (MLX). A message sent while it is still being read goes on from as far as
  that got, and the replies are the same, word for word.
- **Stop works while the prompt is being read.** It waited until all of it
  was: 18 seconds on Qwen3.5 9B for 6,400 tokens. It now takes under one, with
  pictures in the prompt as well — only one being looked at is finished first
  — and what was read by then is kept, so the next message goes on from there.
- **A reply stopped before its first word says so**, with the button to ask
  again beside it, where there was an empty space.
- **Naming a Code session no longer comes before its answer.** The title is
  made once the first reply is done.
- **The window opens with the app in it**, at its size, where it stood empty for
  a moment first.

### Typing goes where you are looking

- **The message box is ready.** Chaty as it opens, a conversation or a session
  you go to, Chat, Code and the studios: you can type at once, where the box
  had to be clicked first. A button beside it leaves you in it.
- **A dialog has the keyboard while it is open.** What was typed over the
  settings or the shortcut list went into the message box behind, and Enter
  sent it. ⌘K's search takes what you type from its first letter, and closing
  a dialog puts you back where you were.
- **An Enter you were already typing no longer allows a command.** In Code,
  one that ended your message, or a word in Chinese input, as the question
  came up also answered it. A key now answers a question that has been on
  screen a moment, with nothing being typed.
- **Esc closes what is on top, and only that.** The model store, the knowledge
  base, the podcast, the menus under the message box and half a dozen more had
  no Esc. And in Code, the Esc that closed the settings stopped the turn that
  was running behind them.
- **Tab stays in the dialog that is open**, where it went on into the page
  behind. And with Cancel reached by Tab, Enter cancels: a deletion was gone
  through with.
- **Changing a message you sent** opens with all of its text on show and the
  caret at the end of it; a long one had two lines and a half, and the caret
  before its first word. What cannot be sent yet, with a reply still being
  written or no model loaded, stays in the box, where Enter threw it away.
- **A list opens at what is chosen**, and the arrow keys, Home, End and a first
  letter go through it.
- **Esc in an input method** puts its candidates away and does nothing else. It
  also closed the dialog, or stopped the reply being written.
- After renaming a conversation, changing a message or closing find, the
  message box has the keyboard again. A name being changed comes selected.

### A download survives a bad connection

- **It goes on where it broke off.** One dropped connection, or a lid closed at
  the wrong moment, and a model of many gigabytes started again from nothing.
  Now the connection is tried again for some minutes, by itself, and the rest
  follows. If it does not come back, what is here is kept: "Try again" goes on
  from there, today or after a restart, with models of both kinds. The
  knowledge-base model, voices, engine updates and Chaty's own updates get
  past a dropped connection as well.
- **Room on the disk is looked for first.** A download that did not fit filled
  the disk and then failed with a message in English. It says at the start how
  much is needed and how much there is.
- **What you have is not downloaded twice.** The store says which builds are on
  this computer and offers to load them, and a vision encoder that came with
  one build of a model does not come again with the next.
- **Stop is at once**, also while nothing arrives, and leaves nothing behind;
  the parts of a split model stayed on the disk, and in the model list. An MLX
  model downloaded again stays usable until the new copy is whole.
- **Two builds of one vision model can come at once.** Both wrote into the one
  file their encoder arrives in, which could leave it broken with nothing said.
  The second now waits for the first one's and uses it, and stopping one
  download leaves the other alone.

### A document in a chat is read, not skimmed

- **As much of it as the model can hold.** Whatever the window, a chat was
  given the first 9,000 characters of an attached file, with the full count
  shown beside its name, and answered the rest from those. It gets what fits
  now, which on most machines is all of it; where not, the chip says how far
  the model reads, and the model knows it too.
- **It stays with its conversation.** A look at another chat, or a restart,
  and the next question was answered without it. A PDF with pictures in it was
  gone after the first question.
- **A scanned PDF can be attached.** Its pages go to a model that sees, where
  the file was refused. In Code too, where a long document can now be read on
  past its first part.
- **It is read while you type.** By the time the question is there, most of
  the wait is over. A question sent while the file is still being opened goes
  as soon as it is.
- **A link is read as a page**, lists, tables, code and PDFs with it, where it
  was the paragraphs alone, up to 5,000 characters. One that does not open is
  said not to have, where the model made up what might be there.
- **A picture goes beside it.** Attached to a chat with a document, it took the
  document's place, for good.
- **A long read says how long.** A hundred pages are some minutes of work for a
  9B model, and a percentage alone did not say so: about how much
  longer stands beside it.
- **Of several files dropped on a chat** the first is taken, and that is said.
- **A message you had sent no longer comes back** into the box of the next new
  chat.

### It goes on while you are elsewhere

- **Work does not wait for you to look.** With Chaty's window behind another or
  minimized, macOS put its page to sleep after some seconds: deep research
  stood still between two searches, Code while it waited for a page or a
  command, and both went on when the window was seen again. They keep going
  now. The export of a long conversation as a PDF could stop the same way.
- **The computer stays awake** for a folder being read into the knowledge base,
  as it did for downloads and replies, and how far it is shows on the Dock icon.
- **Live over a long conversation answers.** One longer than the model can hold
  got silence. The latest of it is what goes along now, with the document the
  conversation is about.
- **A reply cut off is not lost.** Quit in the middle of one, or a power cut, and
  the question was there with nothing under it. What had been written is there
  now, some seconds short at most, in chat and in Code.

### The knowledge base, while you do something else

- **It answers again.** Since v2.4.7 a question with the knowledge base switched
  on stood at "searching" and never came to an answer: the search waited for the
  model that reads documents in a place where waiting ends the search.
- **It goes on out of sight, and says so when you look.** Close the window
  while a folder is read and open it again: how far it is, and a button to stop
  it, where it showed nothing and would have set about the folder a second time.
- **What could not be read is named**, with the reason. A folder's were passed
  over without a word, and of several files only the last one's reason stayed.
- **Your message goes first.** A page of a scan takes the model half a minute,
  and a message sent meanwhile waited for it. The page is read after your
  answer now, and documents can be added while Code is at work.
- **A folder brought in again** takes in only what has changed since. A
  document read again stays in use until the new reading is whole, and keeps
  its tick.
- **Two files of the same name are two documents.** The README of a second
  project took the place of the first's.

### Code gets to the end of a job

Most of all with small models, which this version was tried on.

- **A small job in Code ends when it is done.** Asked to make one folder,
  Qwen3.5 9B made it and then listed it again and again until the turn was
  paused for running out of steps, three times in three; now it ends with its
  answer, in half the time, seven in seven. A model whose thinking says the
  work is done, and which then only looks once more, is asked for the answer
  instead.
- **A question in Code gets an answer, not a fix.** Asked what a project does,
  the same model once read all of it, thought it could answer now, ran the
  tests instead, set about a failing one and ran out of steps with the question open.
  It is told that a question is answered as soon as it can be, with what it
  would fix in the answer. And where you say "no change needed" or "先别改代码",
  no file is changed that turn: a model that sets about it anyway is stopped as
  it begins, and answers in words.
- **Small models put a missed edit right more often.** After an edit whose text
  was not in the file, reading the file again was refused as a repeat, though
  the error asked for it; and an edit that differs from the file only in its
  line breaks or spaces now lands, the words it changes put into the file and
  the rest left as it is laid out. chaty-qwen3.5-4b, which writes a four-line
  JSON file as one line, changes a value in it at the first try, eight in eight.
- **One edit that changes nothing no longer stops the rest.** Several changes
  sent together were all refused where one of them left its text as it was; a
  small model sent that one again and again, and in the end wrote the whole
  page anew to change its title. The others go in now.
- **A failed command points where its error does.** An error in Node's own
  form was taken to name no line, and the model was told that its command was
  wrong when its code was. And where a command fails after an edit exactly as
  it did before, that is said, with the line it stops at; after six edits that
  leave the error word for word the same, Code pauses and says what it is
  stuck on. An edit that breaks a file is shown the line it breaks at.
- **An option is not a file.** A script given a `--top 2` often went on to
  open a file called `--top`, and a small model that saw as much still turned
  the code over twenty times. It is told what each argument is and how to take
  the option out. And where you wrote `--top N`, `--top=3` alone will not do.
- **An option whose value changes nothing** is pointed out, with the value that
  is worked out and never used. The small model had cut its list to the first
  three, printed the whole one, and took the reading of `--top` apart.
- **A file written again as it was** is said to be just that, with the command
  that still fails on it. "Written, 1010 bytes" was taken for a change, five
  times in a row.
- **What an answer tells you to type has been typed.** Where a change is too
  small for a check of its own but the answer gives a command to run, that
  command is run first. Qwen3.5 9B had ended with one that no longer worked.
- **"Not defined", of a name that is there.** Declared inside a `try { }` and
  used in its `catch`, it had a small model looking at the command's arguments
  for twenty steps. The line it is declared on is named, and why it cannot be
  seen from the other.
- **A folder is listed where a file was meant.** Asked to read or outline one,
  Code got an error and spent a step on the right call.
- **Not back and forth.** An edit that brings a file back to a text that has
  already failed says so, and on which command.
- **An edit's closing mark no longer lands in the file.** A small model that
  closed the new text with the old text's mark had the mark written into its
  code, which broke it.
- **A single page is opened as the file it is.** Told to look at its page on
  "the dev server", a small model with no such thing went looking for one, in
  the code, on the web and on one port after another: a first page took it up
  to 23 steps, and now three or four.
- **A thank-you gets a line back**, where it got a report of everything done.
- **A page Code has made gets tried out for real.** Before it says a page is
  done, the model opens it and uses it, and there it often got stuck. A field
  now goes by the words you see beside it; clicking a field and then typing
  works as it does for you; "开始按钮" finds the button that says 开始, and a
  name spaced or bracketed another way finds its field; and
  Qwen3.5 9B, whose way of ending a button's name was read as no name at all,
  can press buttons. A button with nothing behind it is said to have nothing
  behind it, where the model saw no change and took it for the browser's
  fault. A missing favicon is no longer counted as an error of the page.
- **A server started in the background says where it is.** One that prints
  nothing, like Python's, was "running, no output yet" for as long as the model
  asked, and it asked until the turn was paused. A server whose port was taken
  says that at once, and whether another project's server has it, whose page
  was tried out in place of this one's. None is left running with no way to
  stop it.
- **A page being waited for is waited for.** A countdown was read every few
  seconds until the turn was out of steps. Reading it again now waits, to its
  end where that is near; where it is half an hour off, that is said, and the
  answer says what was not tried.
- **A command that prints nothing says so**, so that it is not run again to
  see what it printed.

### Easier to read, easier to reach

- **A picture opens whole**, where a tall one was cut at the bottom of the
  viewer. A click shows it across the full width, to scroll.
- **Small text has more contrast.** Labels, dates, hints and placeholders were
  too faint against the page, most of all in the light theme and on the
  sidebar.
- **One typeface throughout.** Model names, the settings' list and half the
  buttons were in the system's font — Arial on Windows — beside text that was
  not. The dots between two facts have room around them again.
- **Deep research keeps its report.** Closed, or left for a conversation, a
  report that took minutes to write was gone; it is there when you come back.
  You can type the topic as it opens and start with Enter, where both went to
  the message box behind and were sent. A conversation picked in the sidebar
  shows at once, where it opened out of sight behind the report, and a stopped
  knowledge-base report no longer says it is being written.
- **A podcast is there when you come back to it.** A click beside its window
  threw away what had taken minutes to write and record. It is kept now, also
  where you start making it again and think better of it; and one cancelled no
  longer goes on in the next.
- **A picture stays the size it is drawn at.** It grew by a fifth as it was
  finished, and pushed its prompt out of the window; a tall one in a narrow
  window was cut. In the music studio the line of stages, the notes under a
  finished piece and the icon for a score are drawn as they were meant to be.
- **A title ends with a word.** One made from a long first message was cut in
  the middle of a word, and one from a picture alone was in Chinese whatever
  the language.
- **Right-click a conversation** to pin, rename or delete it — in chat, in
  Code and in the picture and music studios. The menu there had a greyed-out
  Copy and nothing else.
- **No flicker before a short read.** The ring that shows how much of a prompt
  has been read appears once that takes a moment, and tokens are counted from
  the reply's first.
- Pictures in a conversation can be opened from the keyboard, and the shortcut
  list shows the Mac's own keys for bringing Chaty to the front.

### Smaller things

- **Sending with no model loaded** opens the list of your models, where it had
  opened the system's folder picker. What you typed stays.
- **What goes wrong with a file is said in your language**, where the system's
  English stood in the middle of a sentence, number and all: "(os error 2)". A
  folder macOS keeps from the app says where to allow it.
- **Find in a chat** does not say "No results" before it has looked, and no
  longer covers the match it is on, as it did in the first message. Esc in the
  sidebar's search clears it, and once more goes back to the message box.
- **Two questions at once** come one after the other, where the second took the
  first one's place. A conversation that could not be saved says so in Chaty's
  own box.
- **Small windows.** The welcome page opens at its top and fits, the hint in
  the message box keeps to one line, and the settings' search has its height.
- **On Windows the GPU gets another chance.** Once loads had crashed its driver
  until there were no layers left to offer, Chaty stayed on the CPU for good,
  where its message said a driver update brings the GPU back. It is now tried
  again when the driver, or Chaty, has been updated.
- **What you delete leaves the disk.** The text of a deleted conversation or
  knowledge base stayed in the free space of Chaty's database until something
  was written over it, and the file never got smaller. It is now cleared as it
  is deleted, and the file is trimmed when Chaty quits.
- Security updates for the libraries that read property lists and talk to the
  Linux desktop.

## v2.4.8 — Plugged in (2026-12-23)

### Chaty's agent in T3 Code and other apps

- **The agent of Code mode runs outside the window.** `chaty-headless acp`
  speaks the Agent Client Protocol, so T3 Code — or any app that takes an ACP
  agent — can run it on the models you have in Chaty, with your Code settings
  and skills, and with the MCP servers that app gives it. It is the same loop
  with the same tools: thinking, a card per tool call with its diff, the task
  plan, permissions, questions with an answer of your own, plan mode, images,
  `/compact` and the skills as slash commands. The model, how hard it thinks
  and the permission mode are picked in that app.
- **Threads share one model.** Each has a process of its own, and one engine
  host runs the model for all of them, a reply at a time: a thread that waits
  for another's says so. The host outlives the app by a minute and saves its
  caches as it goes, so a thread opened again goes on without being read from
  its start; they share the disk space Chaty's own may take, and **Settings →
  Model → Cache** counts and clears them too. While Chaty's window has a model
  loaded that leaves no room for a second one, the thread says which to eject
  instead of filling the memory.
- **On its own, too.** Each release has the agent in an archive per platform,
  `chaty-agent-*`. Where no model is installed it says so, and its setup, in
  the app's terminal, downloads one that suits the machine.

### Smaller things

- **The file being written, counted as it is written.** In Code mode the
  folded line of tool calls and the status line over the input show the lines
  the write or edit going on has added and removed so far, beside the file's
  name. The number is the same one on the step's card, in the run's summary
  and on the turn's changes. A file being rewritten no longer shows most of
  its lines as removed for a moment at a time, and a new one no longer counts
  a line too many until it is done.
- **A picture that is gone no longer ends the conversation it is in.** A Code
  session's screenshots, and the images taken out of a PDF, Word, Excel or
  PowerPoint file, were kept in the system's temp folder, which macOS empties
  when it restarts: after that every message in the session was answered with
  "cannot read the picture". They are now kept with the conversations, up to
  1 GB, and deleted with the last one that has them. One that is gone all the
  same — an attached picture moved or deleted since — is left out, and the
  model is told so; one that is damaged is left out as well.
- **Addresses in Chinese text end where they should.** A link such as
  `**http://localhost:5173**（…` or `http://localhost:5173，…` took the words
  after it into the address and opened nowhere, and the bold around it was
  lost.
- **No white line beside a dark page in the canvas.** A page that says itself
  that it is dark, as most of them do, was shown on white: a line of it ran
  between the page and its source, and the page's scrollbar was white too.
- **Small models and MCP servers.** An argument put a level too deep or too
  high in a call to an MCP server's tool is put where its schema has it. A
  call with one missing comes back with what the tool takes and an example,
  before anyone is asked to allow it, and one the server refuses shows as
  failed. Qwen3.5 9B had called T3 Code's own tools eleven times over with
  the same mistake.
- **A call sent back for a word to you is not taken for one that ran.** Where
  the model went on to something else as if it had, it now gets the result
  before the next one.

## v2.4.7 — Where you left off (2026-12-12)

### Back where you were

- **Going back to a conversation goes on from where it was — after another
  model, a reload or a restart too.** The engine held one conversation in
  memory: open another, come back, and the first was read again from its
  start before a word of the reply — 22 seconds on Qwen4 35B-A3B for a chat
  that opens on a 10,000-token document, two and a half minutes on QwQ 32B,
  17 seconds on Inkling 2 Mini (MLX) for one of 3,600 — and whatever
  unloaded the model, another model, a setting that reloads it or quitting,
  lost all of it. A conversation you leave, in chat or in Code, is now kept
  as it was: in memory as much as memory spares, on disk past that, and on
  disk when the model goes. Coming back to it starts at once, speculative
  decoding on or off: 0.2 seconds on Qwen4, under two on Inkling; back on
  Qwen4 from another model, 0.4 seconds, and on Inkling 2 seconds instead of
  19. What is taken up from disk leaves it at once, its space freed while the
  model holds it, and goes back as it is then when the model is ejected,
  another takes its place or Chaty quits, the latest version of each
  conversation only: what it was before a question was edited is not kept on
  disk, nor is what belongs to no conversation — a podcast, a Live talk, deep
  research, an edit in the canvas. When memory runs short, what was left longest ago goes to disk; the
  disk holds at most 20 GB of it, never more than half the free space, and
  the model used longest ago goes first. Deleting a conversation or a Code
  session deletes what is kept of it, in memory and on disk. A conversation
  with a picture in it — attached to a message, or a screenshot a Code session
  took of its page — is kept as one without: on Qwen4, back to one from
  another conversation in 0.3 seconds instead of 4, and after the model was
  ejected and loaded again in 2.6 instead of 6.
- **The model menu says where a conversation's cache is.** A conversation
  keeps the cache of the model it was last run on: going on with another
  model deletes what the others kept of it. Open the menu on a conversation
  or a Code session, and that model says *cached*: switch to it, and it goes
  on without being read again.
- **Regenerating an answer or editing a question reads only that turn
  again.** On models that read in a way that can't be wound back — Qwen3.5,
  3.6, 3.8 and 4, Inkling 2 — either one read the whole conversation again.
  The engine now marks places in a conversation as it reads it and goes
  back to the last one before the change: on Qwen4 35B-A3B 22 seconds
  became 0.15, and on Qwen3.8 27B (MLX) a regenerated first answer about a
  document came in 7 seconds instead of 39. Rewinding a Code session to a
  question and asking something else did worse: the turns before reached the
  model as a summary, without the files it had read, so the session was read
  again from its start and the files with it — 19.5 seconds on Qwen4 where
  1.2 do now — or, on Inkling 2 Mini, an answer was made up without them. It
  goes on from exactly what those turns sent, as an edited question does.
- **Keeping it on disk is a switch.** **Settings → Model → Cache** shows
  how much the caches take on disk, with **Clear** to delete them; turn
  **Keep caches on disk** off and they stay in memory only, gone when the
  model unloads, and what is on disk goes. It covers chats and Code sessions
  alike.

### Smaller things

- **Portuguese throughout.** Code mode's permission modes and plan mode,
  its summaries of tool calls and what a running step is doing were in
  English in the Portuguese app, as were the slash commands' and the MCP
  store's descriptions; they are in Portuguese now. What a built-in skill
  does, in Settings, follows the app's language — the Chinese app showed
  six in English, the English app one in Chinese — and a description its
  row cuts short shows whole on hover.
- **Titles that are titles.** With thinking off, Inkling 2 works a short
  answer out in one block of text and gives it in the next; a new
  conversation's title, a web search's query and a long conversation's
  summary took the first, so a chat about the Silk Road was named "用户要求
  用不超过12个汉字的简短短语概括这条消息". They take the answer now, in chat
  and in Code; one it was still working out when it reached its length is
  not taken at all, and the conversation keeps its first words as its title.
  A Code session's summary no longer keeps the model's own markup. A first
  message is named, not answered: asked what colours a picture has, Qwen4
  titled the chat "请提供您想要我分析的图片", MiniCPM5 one asking for an
  autumn poem with the poem's first line, and "hi" got "Hello! How can I
  help"; a title says the message's pictures were there, and one too long
  ends at a whole word.
- **A reply's actions are icons.** Copy, regenerate, branch and read aloud
  under a reply were words; they are icons drawn as a question's copy and
  edit are, and the copy turns to a tick once it is copied.
- **Muse-Glimmer 1.5, on both engines.** Meta's own GGUF, with the vision
  projector new to 1.5, and the MLX conversion load and read pictures. Its
  four strengths are the effort menu's low · medium · high · xhigh — 8, 32,
  256 and 512 in its own words — and it starts at xhigh, as its template
  does. The date its template would write into the system prompt is left
  out: Chaty gives the date with your newest message, and a system prompt
  that changed at midnight would have the conversation read again from the
  start. In Code mode it names the tool it calls as the recipient of what it
  writes, and often leaves the name out of the call itself; such a call was
  not read as one — asked for a new file, it wrote the file's path and text
  and nothing ran — and runs now. On the MLX engine its template refuses a
  tool's result without a name, so results went in as if you had written
  them; they go in as results, named as on llama.cpp. And on MLX a
  conversation with a picture in it read the picture and every turn again
  on each message once it passed 2,048 tokens, the most of it the model's
  sliding window holds: asking a second question about a wide screenshot
  took 28 seconds, and takes 5. Muse-Glimmer 1.0 on MLX read a picture that
  is not square with its patches transposed from the order it was trained
  on; it reads them in that order now.
- **Engine updates build again.** Upstream llama.cpp now decodes pictures
  with a library of its own, which the engine did not link, and had moved
  past code seven of the architectures Chaty carries touch; audio.cpp put a
  line of its own where the music engine reports its progress; and the MLX
  engine's library moved to a newer Swift than its updates were built
  with. No llama.cpp or music update built after December 13, and no MLX
  update after December 17. The bundled llama.cpp moves to upstream b13525
  with every architecture carried, and all three build again. Carrying
  Olala over turned up a fault in it: on the CPU, a few wide rows gathered
  by more threads than rows could leave the last rows unwritten (four
  threads, three rows), which upstream's own test of a replayed convolution
  state caught; every row gets its threads now.
- **Speculative decoding keeps the engine running.** With it on, a model
  that carries its own prediction head (Qwen3.5 and 4, SenseNova Loop)
  stopped the llama.cpp engine whenever the engine let go of it — ejecting
  it, loading another, or opening it again at a smaller automatic context,
  which SenseNova Loop does on a 48 GB Mac: llama.cpp b13525 lends the head
  the model's working memory, and the head has to go first, as it now does.
  An engine update set aside after such a stop is offered again once rebuilt.
  SenseNova Loop never answered with it on, either — "Decode Error -1" on the
  first reply: llama.cpp kept no way to wind its recurrent layers back, so a
  guess the model turned down stayed in its cache. It winds them back now as
  it does Qwen3.5's, whose layers they are, and SenseNova Loop answers with
  its head word for word as without it, about a third faster. A model whose
  layers cannot be wound back loads without its head.
- **Follow-ups on Spark-X2.6 start at once.** With thinking off, Chaty put an
  empty thought in front of its past replies, which its template opens
  without one: every message had the whole of the last reply read again, and
  the model saw turns written as it was never trained to. They go back as the
  template writes them now — after a 300-token reply, 19 tokens to read
  instead of 297. Other models whose template does the same are covered.
- **Long Code sessions and full sidebars stay smooth.** Every key typed and
  every word that arrived had all the replies on screen, and every row of the
  sidebar, worked out again. Only what changed is now: in a Code session of
  40 turns a key takes 2 ms instead of 43, and a reply streams at 60 frames a
  second instead of 33.
- **Searching past conversations is faster, and holds nothing up.** On 109 MB
  of history the sidebar's search takes 66 ms instead of 264 and the agent's
  138 instead of 793, and a message is saved without waiting for either to
  end. Ranking a knowledge base of 10,000 passages by keyword takes under
  10 ms instead of 130.
- **The agent's code search is faster, and safe beside a huge file.** On real
  projects a search that took half a second takes under a tenth, with the
  same results. A 4 GB binary in the workspace was read into memory whole
  before it was passed over; its first bytes are enough now.
- **A workspace named build, dist or target can be searched.** Those are the
  folders a search passes over, and a workspace of that name was passed over
  whole: every search came back empty.
- **No false word that a file was deleted.** After a command that removes
  files, the agent was told that one it had written was gone when it was
  there, if the project held more than 1,000 files or the file sat in a
  hidden or a build folder. Each file is looked for by its path now.
- **@ lists the best match first.** It showed the first dozen files met with
  the letters anywhere in their path; names that begin with them come first
  now, then names that hold them, and a slow answer to earlier letters no
  longer replaces a newer one.

## v2.4.6 — Second thoughts (2026-12-07)

### Every answer kept

- **A regenerated answer keeps the one it replaced.** Regenerate used to
  throw the old answer away; now both stay, with ‹ 1 / 2 › under the reply
  to turn between them. Editing a question keeps the first version too, and
  with it everything said after it: turn back, and the rest of that
  conversation comes back as it was. Versions inside versions are kept with
  the version they are in, up to 24 for one turn; they are saved with the
  conversation, and a reply stopped before its first word is not kept.

### Told when it's done

- **A notification when the work is done.** Switch to another app while a
  long reply is written, a Code turn works, a picture or a piece of music is
  made or a model downloads, and Chaty says so when it is done: the
  conversation's title and the reply's first words, or what the turn changed
  and said. Click it and Chaty comes back to that conversation, session or
  picture. A Code turn that waits on you — a change to approve, a folder
  outside the workspace, a question — says that as soon as it waits. Nothing
  is sent while Chaty is in front, and a reply you stopped says nothing. The
  system asks once whether Chaty may send them; **Settings → General → Notify
  when done** turns them off.

### Finding your way

- **Search settings.** The settings panel has a search box over its
  categories: type a word in either language — *temperature*, 温度, *send* —
  and it lists the settings that match, with their category; Enter or a
  click opens the category and marks the setting a moment.
- **The command palette finds settings too**, and lists what it offers in
  groups — actions, models, recent conversations, settings — each with its
  icon. Typing *repeat* and Enter opens Sampling at the repeat penalty.
- **A conversation's outline.** Click its title at the top to see what you
  said in it, a line each, and click one to go back to it; the one you are
  reading is marked. ⌥↑ and ⌥↓ (Alt on Windows and Linux) go from one of
  your messages to the next without it.
- **Ctrl+Tab and Ctrl+Shift+Tab** go to the next and previous conversation
  in the sidebar, as they go between tabs in a browser.
- **The model menu is grouped** by what a model is for — chat, image,
  music — when the folder holds more than one kind.

### Documents read as they are

- **A spreadsheet's dates read as dates.** A date in an Excel sheet is a
  count of days to the file, and that is what the model was given:
  2026-01-01 read as 46023. Dates, times and durations now read as the sheet
  shows them.
- **A Word document reads as it shows.** The code behind a table of
  contents or a link, text a tracked change deleted and the position
  numbers of a text box were read as part of the document, and each text
  box twice. Only what the page shows is read now; a table reads a row to a
  line, an equation reads, and the dotted tab before a page number is a tab.
- **Slides read in the order they are shown, with their notes.** A word set
  in two styles had a space put in it — in Chinese, between characters — a
  slide moved in the deck kept the place it was made in, and a slide taken
  out of it was still read. The deck's own order is followed now, the
  speaker's notes come with each slide, and `&` and other marks read as
  themselves.
- **Slides go into the knowledge base.** Its picker did not offer a
  PowerPoint file and importing a folder passed decks over, though the
  chat read them. Files and folders dropped on the knowledge base go into
  it too: they went to the chat behind it, as an attachment; a file it
  can't read is named.
- **A file that isn't text says so.** An old .doc, a zip or a recording
  dropped in a chat was read as text, and the model was handed a page of
  garbled characters as the document; it is turned away with what to do
  instead — save an old Office file as .docx, .xlsx or .pptx, export a
  Pages, Numbers or Keynote file. The chat's picker offers every kind of
  file the knowledge base takes (Swift, SQL, Vue and others were left out),
  named in the app's language.
- **PDFs encrypted with AES open**, and long PDFs read two to three times
  faster, on an updated reader; a PDF built to nest without end no longer
  takes the app down. With it, the spreadsheet reader, the zip reader and
  the sanitizer for diagrams are on their fixed releases.

### Smaller things

- **Tips in the app's look.** What a button does showed in the system's
  tooltip, in the system's colours whatever the theme; it now shows in the
  theme's colours, once the pointer has stayed on the button a moment —
  passing over buttons on the way somewhere shows nothing, and after one
  tip the next along a row of icons needs only a short stop. A tip that
  only adds to what its element already says — a model's file in the model
  menu, a conversation's full title — waits longer, and reading down a list
  no longer opens one after another; the music studio's hint to drag over
  a track waits too. What a setting's dotted label explains is there to be
  hovered, and shows after a short stop — in the music studio too, where it
  did not show at all — as does a source's preview under a cited answer.
  A tip says only what is not already in view: a conversation's title
  shows when its row cuts it short, and the version at the foot of the
  sidebar, the canvas's preview and the handles that resize the sidebar
  and the canvas's panes have none.
- **New conversations suggest something new.** Four ideas are drawn from
  twenty-six, each of a different kind — explain, write, code, plan, think,
  learn — drawn again for each new conversation, with **Other ideas** for
  another four. Picking one puts it in the box with the cursor at its end.
- **A model that only thinks keeps thinking on.** Qwen3's Thinking
  releases, Qwen3-VL Thinking, QwQ, DeepSeek-R1's distills and others like
  them were trained only to think: their chat template opens a thought for
  every reply and has no way not to. Thinking off did nothing on QwQ, and
  Qwen3-VL 30B-A3B Thinking thought anyway on one question in three. On such
  a model the thinking switch now reads **Always**, Code mode's **Off** is
  set aside, and a reply or a Code turn is asked for with thinking on; every
  other model keeps the setting you left it at. Chaty tells these models
  apart by what their template does when asked not to think, not by their
  names.
- **A model that thinks with thinking off no longer answers with its
  thought.** Thinking off gives the model an empty thought to skip; a model
  that thinks on after it closes the thought itself, and everything it
  thought was shown as the answer, copied with it, exported with it and sent
  back to it as what it had said. That thought is now left out of all four,
  as it is in Code mode.
- **A model's size is all of it.** A model that comes in several files was
  shown at the size of its first: Qwen4 35B-A3B, in two parts and a vision
  encoder, read 23.9 GB for the 34.6 GB it takes. The model menu, the model
  chip and its info now count every part, and a model that is a folder
  (MLX) everything in it, its tokenizer and configs too; a music model
  counts its configs. Deleting a split model kept in the models folder
  itself takes all its parts, not just the first.
- **Engine updates carry every architecture again.** Upstream llama.cpp had
  moved past code that Olala, Maxwell-V1, Unlimited-OCR-2 and GigaChat 4
  touch, and engine updates left those four out: their models ran on the
  engine bundled with the app, without what upstream had fixed since. Each is
  reworked onto upstream's current code, and the bundled llama.cpp moves to
  upstream b13085 with all of them.

## v2.4.5 — Room to think (2026-12-04)

### Qwen4

- **Qwen4 35B-A3B runs on llama.cpp and on MLX.** Its three rungs of
  thinking — low, high and xhigh — are in the thinking menu, and it starts
  at high, as its makers set it, until you pick another; with thinking off it
  answers straight away. It reads pictures with its vision encoder on
  llama.cpp, calls tools in Code mode in its own format, and each turn reuses
  the last, a picture's turn too. On an M4 Pro it writes about 40 tokens a
  second on llama.cpp and 48 from MLX's 3-bit build, and a Mac with 48 GB
  opens it with a context of 486,144 tokens on the one and 491,520 on the
  other. The bundled llama.cpp moves to upstream b12973, which reads it.
- **Set up for me offers it**, sized by the memory it takes rather than by
  its download: of the Q4_K_XL's 37 GB, 11.5 are its n-gram table, which
  llama.cpp reads from the file a row at a time and never holds whole. MLX
  holds the table whole, and on a Mac its 3-bit and 4-bit builds are in the
  same list, offered where they fit.

### Fixes

- **Speculative decoding gives the reply it promises.** With it switched on,
  a guess from a GGUF model's prediction head that the model turned down
  was taken for one it accepted: the model went on from a token it had
  refused, and replies came out with words missing or said twice — Qwen4
  35B-A3B stopped counting to 80 at 1 and summed the first 15 primes to 330.
  A refused guess now ends the run on the model's own token. With greedy
  sampling, five test prompts of six and every second turn come out the same
  token for token as with the switch off, the sixth parting at a near tie,
  and replies still arrive up to a quarter faster, prose the least.
- **The speed shown is the speed of the reply.** Code mode's running figure
  counted from the moment a step was sent, the wait for the prompt with it,
  and on a short step that wait was much of the time: with speculative
  decoding on, Qwen4 35B-A3B read about 28 tokens a second while a step ran
  and 50 when it ended, step after step. With it off, llama.cpp's own figure
  took in the end of the prompt, still running on the GPU when its clock
  started, and read 20 to 38 where the model wrote 42. Both now count only
  the time spent writing: on an M4 Pro, 48 to 51 while a step runs and 52 to
  56 at its end with the switch on, 37 to 41 and 42 with it off. Chat's
  running figure no longer counts the prompt read after a thought the
  template opens.
- **A model's parameters are counted as its makers count them.** The model
  information panel added in tables a model only looks up and the layers it
  drafts with: Qwen4 35B-A3B showed 56.38 B, its n-gram table and
  multi-token-prediction layer among them, and Gemma 4 E4B 7.5 B, its
  per-layer tables among them. Both engines now leave them out: 35.04 B and
  4.70 B.
- **A model in parts sees again.** The store downloads a large model as two
  or more files; their parts were taken for as many models, so the folder
  looked shared, and the vision encoder beside them was left unpaired — the
  model loaded unable to read a picture. The same happened to a second
  quantization of a model downloaded beside the first. Both now pair.
- **A Mac's automatic context counts only what goes on the GPU.** The
  per-layer tables of Gemma 4's E models and Qwen4 stay on the CPU and are
  read from the file as needed, but were counted as if they filled the GPU's
  share of memory: Qwen4 opened with 88,832 tokens of the 486,144 a 48 GB Mac
  holds. A vision encoder, which does go on the GPU, was not counted, and a
  context fitted without it could fail to allocate and be halved.
- **Windows and Linux size a model in parts by all of its parts.** The
  memory check and the number of layers put on the graphics card read only
  the first file of a model split in two, and could offer a card up to twice
  the layers it holds.
- **Each rung of thinking is offered once.** The templates of unsloth's
  Qwen3.8 GGUFs and Bonsai 2.5 read high as xhigh, and the menu offered
  both; it now offers the one, and a rung picked before lands on the one
  that thinks as it did.
- **A model starts at its own rung of thinking until you pick one.** Every
  model with a ladder started at its top rung, and that was then kept as if
  chosen.
- **Code mode says where a failed command went wrong.** A command sent again
  after it failed was always answered "the error lives in the code — open
  the file at the line it names", even when it named none and the command
  itself was wrong. flint 1.1 sent the same `sed -i 's/…/'` back three times
  over it. A build or a test that went red, or an error that names a line,
  still points at the code; anything else is told to change the command or
  use edit_file. GNU's `sed -i`, which a Mac's sed refuses with a message
  that says nothing of why, is answered the first time with the form a Mac
  takes.
- **A call with its arguments wrapped once more runs.** A model that put a
  call's arguments under one more `args` or `arguments`, as flint 1.1 now and
  then does, was told the command was missing and wrote it the same way
  again. A call to one of Chaty's own tools whose only argument is such a
  wrapper is read for what is inside it; a tool from an MCP server is taken
  as written.
- **Code mode stops a call that never ends.** flint 1.1 with thinking off
  sometimes opened a call, wrote a result of its own making where the
  arguments go, and opened another, a hundred times and more, until four
  minutes later the step ran into its token limit. Six calls opened and none
  closed now ends the step there and samples it again, as a character
  repeated to no end already did.
- **An answer that only says what it is about to do is sent back to do
  it.** A turn could end on "I'll create the file hello.txt…" with no call
  made. Answers that open with "I'll", "I will", 「我先」 or 「我来」 are now
  caught with those that open with "Let me" and 「让我」.
- **MLX leaves the rest of a model's files as they were.** Where Chaty adds
  what a model's config leaves out — the bits of a layer packed wider than
  the rest, the tokenizer's spacing default — it rewrote the whole file, and
  `0.0` came back as `0`: RecursiveSI's flint-v1.1-int4 then failed to load in
  mlx-lm and apps built on it, for a folder they share. Only the lines Chaty
  adds now change.
- **Image engine updates come again.** stable-diffusion.cpp now takes a
  picture's progress and previews through one callback set on the loaded
  model, where it took two set for the whole program, and from December 5
  the image engine updates in Settings → Runtimes failed to build on it,
  leaving the one of December 4. The image engine builds on either form, a
  picture the same to the byte with its steps and previews reported as
  before; and a release from before such a change is built on the newest
  upstream it still compiles against, rather than on none.

## v2.4.4 — Right fit (2026-11-29)

### Set up for me, made again

- **Picks for this computer, from the models Chaty runs best.** Set up for
  me reads how much memory the computer can give a model — a Mac's unified
  memory, a graphics card's own, or half the RAM without one or with
  graphics built into the processor — and leads
  with the one that suits it best, the others that fit beneath it: for chat
  and code, for pictures and for music, each on a tab of its own. A card
  says in a line what its model is best at, what it can do — code, pictures,
  thinking, Chinese, many languages, long documents, speed — and how much of
  the memory it will take. Each comes in the sizes and quantisations that
  fit, the largest that leaves room chosen for you and the others a click
  away; on a Mac, the MLX builds are in the same list.
- **Only models Chaty has run end to end are offered**: their templates,
  tool calls, thinking switch and cache reuse checked here, on both engines
  where both run them. They download from Hugging Face as the store does,
  with their progress on the card and in the store alike, and a model
  already downloaded loads from its card. Anything else is a click away in
  the store.

### New models

- **GigaChat 4** (Sber's 37B mixture of experts) runs on llama.cpp and on
  MLX: reasoning on or off, its own tool calls in Code mode, and each turn
  reuses the last.
- **Aion 1.0 Instruct** (Microsoft, 2.3B) runs on both engines, with its
  tool calls.
- **Raon-1 mini** (KRAFTON's 29B mixture of experts) runs from its release
  GGUFs, which llama.cpp does not read yet, with its five rungs of thinking —
  low to max, steered inside the engine as its makers' own server does — in
  the thinking menu. A different rung, or thinking switched, reads the
  conversation again: the cache was read at the other one.
- **Ternary Bonsai 2.5 27B** — a 27B model in 8 GB — runs from its Q2_0
  GGUF and its 2-bit MLX build, with thinking, tool calls and pictures. The
  store no longer offers its PQ2_0 and PTQ1_0 files, which only its makers'
  fork of llama.cpp reads, and offers the file with a multi-token-prediction
  head as a choice of its own.
- **FIBO 2.0** draws on the image engine. Dev draws, at real CFG, and edits
  a picture you give it once Qwen3-VL's vision projector is beside it; Edit
  Turbo edits in four steps.
- **Magenta RealTime 2** makes instrumental music from a few words of
  style, 2 seconds to 5 minutes of it; the small model makes 10 seconds in 6
  on an M4 Pro. The music engine moves to audio.cpp 8536575.

### Fixes

- **A downloaded Chaty opens on a Mac without a trip to Terminal.** The app
  was signed ad hoc, so macOS said it could not verify it, and opening it
  took `xattr` in Terminal or Open Anyway in System Settings. It is now
  signed with a Developer ID, every engine inside it under the hardened
  runtime, and notarized by Apple, the ticket stapled to the app and to the
  .dmg: macOS asks once whether to open an app from the internet. It asks
  for the microphone once more after this update, and keeps that answer
  through the updates after it. The engine updates for a Mac are signed the
  same way.
- **Qwen3.8's templates reuse the last turn with thinking on.** The
  templates of the Qwen3.8 family — unsloth's Qwen3.8 GGUFs and Bonsai
  2.5's among them — read a past thought only from its own field, while
  Chaty handed it back inside the reply, so with thinking on each turn read
  the whole conversation again. The thought now goes back in its field: on
  Bonsai 2.5, 79–95% of each turn is reused instead of none.
- **On MLX, a model whose template opens its thought without a newline** —
  GigaChat 4's — no longer reads the whole conversation again each turn with
  thinking on.
- **A picture no longer stays at "Loading weights" until it is done.** Since
  the image engine update of November 28, stable-diffusion.cpp loads a
  model's weights with its first picture and no longer names its stages in
  its log; Chaty now follows the engine's own report of them, so the first
  picture shows its weights loading, and every picture its steps, with
  seconds per step and the time left, and its decoding.
- **One click no longer downloads two models.** A repository with two
  models side by side in the same quantisations — FIBO 2.0's Dev and Edit
  Turbo — listed each quantisation once, and getting it brought both; each
  is now a choice of its own, named after its model. Files no ggml engine
  reads, such as ConvRot's `_Q8_CR`, are not offered.
- **A draft model is no longer taken for the model.** Gemma 4's Q8_0
  downloaded its multi-token-prediction head as a second part of the model,
  and could load that instead; Inkling 2's 0.5 GB draft was offered as a
  "Q8_0" of its own. Files made for speculative decoding are no longer
  listed.
- **A template's comments no longer decide what its model can do**: Aion's,
  which mentions thinking only in a comment, had it taken for a model that
  thinks.
- **A page's picture in chat no longer stays grey.** A page with a loading
  screen that went a little after it loaded was pictured as that grey
  screen, and kept so; one that faded itself in was pictured before it had,
  and one that asked a question as it opened drew nothing. The picture now
  waits for a page to settle and for its loader to go (one still there at
  the end is left out of the picture), a question is answered as if by
  someone who said yes, and a picture with nothing in it is made again next
  time rather than kept. Pictures made before are made again.
- **A Windows laptop's built-in graphics are no longer taken for a graphics
  card.** Windows named no GPU integrated or discrete, so an Intel or AMD
  processor's graphics, with 128 or 512 MB set aside, counted as a card with
  that much memory of its own: Set up for me found nothing that fit, and the
  store called every model a partial offload. They are read as the shared
  memory they are, and the hardware panel names them so.
- **Every error reads in one language.** Six — a PDF with no text layer, a
  scan the vision model could not read, a document too large to index, a
  folder that is not an MLX model, a model whose output came out blank, and
  a run that ended mid-step — were written in Chinese and English at once;
  they follow the interface language, as the rest do.
- **Engine updates for llama.cpp build again.** Upstream moved past the code
  six of the architectures Chaty carries touch, and an update that then left
  out Raon-1 mini's steering did not build at all. The bundled llama.cpp
  moves to upstream b12921 with every one of them carried; an update that
  leaves the steering out still builds, and runs Raon-1 mini on the bundled
  engine instead of being set aside for it.

## v2.4.3 — Steady hands (2026-11-16)

### The model knows where it is

- **Chat opens with a few lines from Chaty** (Settings → Chat, on by
  default): which model is running and on which engine; that it runs in
  Chaty, offline, on this computer — its system, chip and memory; what Chaty
  can do and where — the + menu's files, knowledge base, web search and
  voice, Code mode, the studios; and how its reply is shown — Markdown,
  formulas between $ signs, Mermaid diagrams, a page in an html block. Asked
  who it is, a model gives the name of what is running, not one it remembers
  from training; it no longer offers to look up what it cannot reach, and
  points to where the app does it instead. Your own system prompt follows
  it. Show what it says, under the switch, shows the words for the model
  loaded now. They read the same every turn, so they cost one read of the
  prompt, not one per message.
- **A model that takes over a conversation knows it.** Switch models partway
  through and the one answering now is told which others wrote the replies
  above — so a reply above saying "I am Gemma" is not taken for its own, and
  asked who it is, it gives its own name. With the switch off, the model is
  told nothing, as before; Code mode is unchanged.

### One thing at a time

- **Code goes on while you read elsewhere.** A session at work can be left:
  another session opens as it is, and chat can be read. Nothing can be sent,
  in either mode, while the turn runs — a tab on the box's top edge says
  where it is, and View goes back to it — and the model can be neither switched,
  unloaded nor reloaded meanwhile; the model menu and Settings say why. A
  chat reply being written holds Code mode's send the same way, and the
  knowledge base, Deep Research, the podcast, the canvas's next version and
  live voice wait for either — or for a load — saying which. A load holds
  chat's send as it holds Code's, a tab on the box saying a model is loading;
  with no model in yet, Enter no longer opens the folder picker meanwhile. Live voice, open,
  holds the model in turn. A question or an approval the turn waits on is asked
  on its own screen, not over the one you are reading, and Enter there
  answers nothing it cannot show.
- **Opening Deep Research or a podcast no longer frees the model mid-reply.**
  Opened while a chat reply was being written, either one let go of the
  engine's lock as it appeared: the model could then be switched, unloaded
  or reloaded under the reply.
- **Each Code session says where it stands**, in its row and not in a mark
  of its own: a light passing over the title of the one running; a thin
  accent bar beside one waiting on you — a question, a change to approve, a
  paused run; the full weight of an unread title on one that finished while
  you were away, until you look. In chat, a hairline under the Code tab says
  the same, until you are back in Code mode. Chat's conversations do as well: a light over the one a reply is
  being written for, the full weight of one that was answered while you
  read another, and, in Code mode, a hairline under the Chat tab while it is
  written and once it is done.
- **Chat goes on while you read another conversation.** A reply being
  written no longer holds the sidebar: another conversation, or a new one,
  opens as it is, with nothing sent until the reply is done — the tab on the
  box's top edge names the conversation, and View goes back to it, the reply
  still coming in where it had got to. Stop is on its own screen. A
  conversation deleted while its reply is written stops it, and nothing is
  saved into it afterwards.
- **A new title comes in softly**: a Code session named after its first
  message, a conversation after its first reply, fade in out of a slight
  blur rather than change in a frame.
- **Downloads go on in the background.** The store and Set up for me can be
  closed while a model comes down — the rest of Chaty in use — and opening
  the store again shows every download at its top, wherever it was started:
  how far, how long is left, stop it, load it once it is in. Others can be
  browsed and fetched meanwhile. A hairline under the model chip fills while
  one runs, the model menu gives its share, and a notice says when it is in.
- **A load can be stopped at any point**, with one press of the button that
  opens beside the model chip while it runs: the engine it started ends, its
  memory with it, and Chaty is left with no model rather than half of one. A switch that
  failed or was stopped no longer leaves the chip naming the model that was
  let go before it.
- **A model loads with the context it settled on last time.** With the
  context on Auto, the first load of a model on a computer works out how
  much of it memory holds; later loads start from that — the same length
  every time, said the first time and not again — where each worked it out
  anew, and a GGUF the GPU could not give its first context tried that one
  again. A GGUF context that cannot be allocated is tried shorter on the
  weights already read, where every halving read them all again. A new build,
  a new copy of the model, another GPU-layer or speculative setting, or other
  memory works it out afresh. The memory free that day is weighed all the
  same, on a Mac too now: when it is too little for the context, another
  program holding some, the context is shorter for that load and says so, and
  the next is back to the usual one.

### Code mode

- **The answer you asked for survives the wrap-up check.** When the check
  held an answer back to tie up loose ends, what a small model wrote next was
  often a reply to the check — "all checks passed ✅" — and that was all you
  were shown, the answer about what it had built gone. That answer now comes
  first, with what the model said after the check below it, unless what it
  said is the answer again; a turn that pauses after the check shows it above
  the pause. The check asks for an answer to what you asked, with the
  verification after it.
- **A page opened from its file counts as walked.** A page written in Code
  mode and opened in the browser from disk — no dev server — runs the
  scripts in its folder, and walking it now counts as running them. The
  wrap-up check used to ask for a run of those scripts after the walk, then
  again as "you still have not executed a single verification", while the
  check tool it named answered that a page is checked in the browser; a small
  model went round between the two. The check's second push-back is kept for
  a model that ignored the first, not given to one that went and ran or
  walked something since.
- **Code's think limit closes the thought, and the step goes on.** Settings
  → Code's think limit works as chat's: a step still thinking at that many
  tokens has its thought closed there, in the model's own markup, and acts
  in the same step, what it thought kept — where the step was stopped and
  the model told in a message of its own to act, its next step not thinking.
  With no limit set, a thought about to fill the step is closed a quarter
  short of its length, so a step that thought to its end no longer ends with
  nothing done.
- **A screenshot no longer breaks a session.** A vision model such as
  Qwen3.5 keeps a screenshot as up to two thousand tokens while moving its
  position on by a few dozen, and the window was counted by positions: a
  session with a few screenshots looked half full while it was full, its next
  prompt failed with "Eval failed with code: 1" — and, the screenshot still in
  it, so did every prompt after. The window is now counted by what it holds,
  so the context ring, compaction and the limit see what a picture costs; a
  prompt that does not fit lets its older pictures go and runs again, and a
  picture the engine cannot take is left out instead of ending the turn. In
  chat, a conversation whose pictures no longer fit leaves its earlier ones
  out of what the model is given.
- **The end of a run stays in view.** With tool calls folded, the view
  stopped following the turn — every time the model went from speaking to
  calling a tool, the words it had said moved under the run's line, and
  WebKit, taking them out before putting them back, moved the view up, which
  was read as you scrolling away. The view is now let go only when you move
  it — the wheel, a key, the scrollbar — and anything else that moves it is
  put back before it is drawn; in chat too.
- **A file read again for something not in it is told where that is.** The
  function or name the model said it was after is looked up across the
  workspace — on these lines, in another file, or nowhere yet — where it was
  told only that the file had not changed, and read it again until paused.
- **A plan sent again and again is answered with the look it was for.** A
  small model whose plan starts by looking at the workspace, and that sends
  the plan again instead of looking, is handed the workspace's overview, once
  — something new in its context where every refusal had left it as it was —
  and pointed at the plan's next item. The move a refused plan is shown fits
  the plan's first item — a look, a file, a directory — and a tool the
  model's own thinking settled on is the one it is told to send.
- **Qwen3 thinks all the way through a long task.** The first Qwen3 models
  (before 3.5), run as GGUF, were handed each tool's result in a kind of turn
  they were never trained on, and a few steps into a task stopped thinking: a
  step that looked obvious — the tests after an edit — had its call written
  straight into an empty thought, and the run went round between two or three
  moves. A result now comes to them as it did in training, and while their
  thought is open it can neither hold a call nor close before it has said
  something. Every other model writes what it wrote before, to the byte.
- **Steps going round are caught.** Two, three or four steps taken over and
  over, each result the same every time — an edit that does not land and the
  test after it; a permission refused, another way, the first again — went
  on to the step limit, as only a call repeated straight after itself was
  caught. The third time round, the step is held and the model told which
  steps it has been going round; still going, the turn pauses, and Continue
  tells it the same. A result that changes, if only in how many tests fail,
  is work going on; a clock time or a job number changing is not.
- **`note` sent as a tool of its own** — the model meaning to tell you
  something — is passed on to you, and the model told the word goes with a
  call, where it came back "unknown tool" and was sent again two steps on.
- **A command that finishes and leaves something running** — an installer
  whose helper stays behind — is said to have finished, what it left kept as
  a background task, where it was taken for a dev server and the model sent
  to open it in the browser.
- **A reply that writes a tool result of its own does not end the task.** A
  model read the file, then answered with `<tool_result name="edit_file">
  port changed to 8080</tool_result>` and never called the tool, and the turn
  ended on a change that was never made. Such a reply is held back — twice
  at most — and the model told that nothing ran.
- **A call written as the tool's name and its arguments runs** —
  `{"bash": {"command": "…"}}`, a whole reply and nothing else — where it was
  taken as the answer. And a model re-reading a file for something is no
  longer told the loop's own words, `tool_result`, appear nowhere in the
  workspace and that it should write them.

### Nothing stutters

- **An MLX model's load bar no longer stands still.** It went by the engine's
  share of memory, which on a large model rose to about half and then fell
  while the weights moved to the GPU, so the bar stood at half for the rest
  of the load — fifteen seconds on a 34 GB model — through the weights and
  the first pass through the model that sets the context to what memory
  holds. The engine now says how far it has got: the weights by what has
  actually been read in, then the first pass, and the bar keeps moving to
  the end.
- **A page's picture appears without a hitch.** It is made out of sight, one
  page at a time, while you are not scrolling or typing — any scroll or
  keystroke, and it stops to be made again a moment later — with the page's
  own animation slowed to a few frames a second while it builds; it is put
  on screen one at a time; and it is kept across restarts, so a conversation
  opened again shows its pages without running them. Made in the open, a page
  cost the app its frames as its picture came.
- **A long code reply no longer hitches as its block closes.** The code stays
  drawn line by line, as it streamed, where it used to be highlighted and
  built again whole the moment its fence closed — the stutter at the end of
  every long page or script.
- **The first diagram or formula of a session no longer hitches.** Mermaid,
  its flowchart and sequence drawing, Chinese labels' measuring and KaTeX's
  fonts are made ready while nothing moves, where the first diagram or
  formula in a reply paid for them in long frames as it streamed.
- **A diagram wrong in many lines, or a page of many parts, no longer holds
  the window.** Finding which lines of a badly broken diagram can be drawn is
  done a little at a time, between frames, and given up past a budget for
  what was found by then; a long page's picture is cut to what shows in one
  pass, where it used to measure the page part by part — either could freeze
  the app for seconds, with nothing in the log to say why.

### Nothing jumps

- **The way back to the latest goes when the latest is in view.** A long
  code block folding as its fence closes brings the end of a chat up to a
  view left part-way through, without any scrolling — and the round arrow
  stayed over it. It is read again whenever the conversation changes size.
- **Code mode's welcome holds still while a model loads.** The tab saying
  a model is loading came up over the box and pushed the centred
  "Coding agent" and its Open workspace button up, then let them drop back
  once the model was in; in an empty session it now stands over the box
  without moving them.
- **The sidebar slides** away and back (⌘\\ or its button), in chat, Code
  mode and the studios, the panel widening into its place — it vanished in a
  frame.
- **What opens and closes goes from one height to the other — by a click
  or by itself, the same way**: a folded code block, a thought, the sources,
  a long message, a diagram's source; Code mode's steps, thoughts, runs and
  changes, a card opening as its call is written and folding once it has
  run, the thought being written folding away as its step takes over; the
  rest of a diff, the finished background tasks, an MCP entry's fields and
  the image studio's negative prompt. A thought folds itself away
  smoothly as the answer starts, a long code block settles into its window as
  it grows past the fold, and a finished page's window grows into its
  picture — each of which used to move the reply under it in a frame. A
  block written folds to its first lines the moment its fence closes, while
  the reply goes on, where it stayed in its streaming window until the whole
  reply was done.
- **Code mode's thought is written as chat's is**: its words fade in as
  they come, set as Markdown where it was plain text. A folded run's line
  goes from one state to the next — "Reading…" to "Read 3 files" — the new
  words whole at once, the caret after them gliding to where they now end. With tool calls folded, a thought
  that goes on past three seconds opens under its run's line — its newest
  words in a short window, as they are written — and folds away as the model
  moves on; the run opened shows its steps as before. While the model
  speaks, the line over its words says so — the last run's, as when it
  thinks after one — and the run a call begins comes in under them as a
  note does; the words stay where they are. The line went and came back
  with every sentence before a call, and the words moved under the runs and
  came in again.
- **Every light passing over something goes at one pace** — "Thinking"'s:
  a busy row or tab, the line saying why something waits, a model loading,
  Live's "Thinking", the store's placeholders and a picture being made each
  had a speed and a band of their own.
- **Reduce motion in Settings stills all of it**, as the system's setting
  did: the heights and widths moved from script went on moving with only the
  app's own setting on.
- **The end of a reply holds still as it settles.** A page's card opening
  to its picture once the reply was done, a block folding as its fence
  closed, a thought folding away: the end was kept in view only as the reply
  changed, a frame or more behind, and its bottom jumped up and down while
  these opened and folded. It is kept there in the same frame now. Starting
  a turn in Code mode, the spinner folds as the thought opens, where the end
  went up and came back down.
- **Menus, the model menu, previews, the shortcut sheet, find, the
  diagram viewer and notices fade out** as they came in; switching between
  chat and Code mode fades; Code mode's run line and the attachment bar open
  and close over the input rather than jumping it.
- **Loading a model says which, and goes from one to the next.** The model
  chip names what is being let go and what is being loaded ("Loading
  Qwen3.5 9B · 45%"), a light passing over the words, each state coming in
  from a soft blur and the chip's width going to the new one; the bar under
  the top row fades in, fills the rest of the way when the model is ready,
  and fades. A switch used to show the old model's name all through it, then
  the new one in a frame, the bar gone wherever it had got to.
- **While a reply is written, its count and rate count up** beside the
  context ring, as Code mode's do, where the line went blank; the ring stays
  and, in both modes, sweeps to its new share once the reply is done; why it
  ended shows when it has.

### What replies are made of

- **A thought can be cut short.** While a chat reply is thinking, Skip
  appears at the end of its Thinking line when the pointer is over the
  thought: the thought ends where it stands, kept as it was written, and the
  answer begins from there — closed the way the model closes its own, so the
  next message still picks up where the conversation left off instead of
  reading it all again. On both engines, for every model whose thinking the
  chat shows.
- **A limit on how long chat thinks** (Settings → Chat, off by default): a
  reply still thinking when it reaches that many tokens skips the rest of its
  thought there, as Skip does by hand — what was thought kept, the answer
  begun. It goes up to the loaded model's context window.
- **A floor under it, experimental** (Settings → Chat, off by default): on,
  a reply may neither end its thought nor give its answer before it has
  thought that many tokens — up to half the context window, let go early once
  the conversation fills three quarters of it. It is the limit or the floor,
  never both: turning one on turns the other off. Skip still ends a thought
  held by it.
- **A thought going round is closed**, in chat and in Code mode, on both
  engines: one writing the same stretch for the third time, or the same
  line over and over with only a number changing, is closed where it stands,
  as Skip closes it, and the model answers from what it had thought — where
  it went on until the reply's length ran out with no answer. A draft copied
  out clean, a list checked item by item and a call begun inside the thought
  are left alone; a model rephrasing its way round the same idea is not
  caught, so long reasoning is never cut. It holds under the floor too.
- **A finished page's picture is up about half a second after the page is
  written**, while the rest of the reply is still coming — and a page whose
  fonts or scripts come from somewhere that does not answer (Google Fonts,
  where it cannot be reached) is pictured all the same, within a couple of
  seconds, where it used to stay grey. A title too long to sit beside the
  picture goes under it, the two centred together.

### More image models, ready from the store

- **Most popular text-to-image models download ready to draw.** Getting one
  from the store brings what it needs beside it — its VAE, the language
  model that reads the prompt, a vision encoder or a tokenizer — as Qwen-Image
  and Z-Image already did, now for FLUX.3 Image Klein and Klein Base,
  MiniMax-H3-Image, P-H3-Image, Krea 2 Turbo and Raw, MOSS-Image, FLUX.2
  [dev], ERNIE-Image and its Turbo, Anima, Ovis-Image, LongCat-Image,
  Iris-3B, Mage-Flow, Chroma1-Radiance, Qwen-Image Edit (2509 and 2511
  included) and Stable Diffusion 3.5, each set up with the steps, guidance
  and schedule its makers draw with. Qwen-Image 2.1 Turbo and the H3 models
  draw on the eight- and six-step schedules they were trained for.
- **The store reads what a model is from the file itself**, its first
  megabytes, before anything is downloaded — so a fine-tune or a
  quantization under a name of its own gets its family's files too, and a
  checkpoint carrying its own VAE (second-state's Stable Diffusion 3.5) is
  loaded whole, needing none. Where the name is all there is, the model
  card's base model is read as well. A model of a family Chaty does not
  set up says so before the download, as before.

### Finding your way

- **Each reply says which model wrote it**, at its foot on the right on
  hover — a conversation can pass through several — and a chat exported says
  it of each reply too: in JSON and Markdown, and on the web page and PDF at
  each reply's foot. The JSON export no longer names one model for the whole
  chat at its top.
- **The voice sample speaks English with Chinese voice support off.** In the
  Chinese interface it played the Chinese sample to the English voice, which
  read every character as "Chinese letter". And the English voice is no
  longer handed what it cannot read anywhere: a few Chinese, Japanese or
  Korean words in an English reply are passed over, not spelled out as
  letters.
- **Your message's copy and edit sit under it, at its right, on hover**,
  where they sat centred on its left side, half-way down a long one. In Code
  mode the same, with copy beside rewind.

### Taking a chat elsewhere

- **Export a chat as a PDF**, from the same menu, saved where you choose with
  no print dialog: laid out as Chaty draws the chat, in the theme you use —
  its fonts, code colours, tables, formulas and diagrams — with the theme's
  background edge to edge. It is cut into pages where it reads well: a code
  block, a picture or a formula moves to the next page whole when it fits on
  one, a long reply runs on across pages, and code the screen would scroll
  wraps. Its text can be selected and searched, and it is titled after the
  chat. On the paper your system uses, A4 or Letter.
- **A chat exported as a web page prints whole** from the browser it opens
  in, where it printed its first screen; and it keeps what the app shows —
  your message's rounded corners, the code theme's background, the answer
  size, and a theme that follows the system as it looks now.

### Inkling 2

- **Inkling 2 and Inkling 2 Mini run, with their reasoning, effort and tool
  calls.** The bundled llama.cpp moves to upstream 29b52d3, where Inkling 2
  Mini's looped layers arrived, with a fix upstream has not merged yet on top:
  without it the passes through the loop after the first run the experts
  without their NVFP4 scales, and Unsloth's quantizations answer at a
  perplexity of 130 instead of 7.65. Its thought shows in the reasoning panel
  and its answer as the reply, where generation stopped at the end of the
  thought; its effort ladder — low · medium · high · xhigh — is offered. In
  Code mode it calls tools in its own blocks. Pictures with its mmproj, each
  in a block of its own as its template lays them out.
- **On MLX too, pictures included.** mlx-swift-lm does not carry Inkling, and
  mlx-lm has it only in a pull request not yet merged; Chaty's MLX engine
  ports it — the loop, experts in NVFP4 and MXFP8 as MLX checkpoints mix
  them, and the vision tower, whose output matches the reference's to within
  bf16 rounding. A picture is read as the reference reads it, its own colours
  rather than converted from its profile: a Display P3 screenshot converted
  to sRGB had most of its pixels moved by up to 20 levels.
- **Each turn and each Code-mode step reuses the whole of the last, on both
  engines.** Inkling's state runs through the whole conversation, so a prompt
  that differed from what it had read by one token was read again from the
  start. Its turns now go back to it exactly as it wrote them, where they
  were rebuilt from their parts and came out differently; 94–100% of every
  step's prompt is reused, thinking on or off.
- **Thinking off answers straight away, and turning it off or on keeps the
  conversation.** Inkling has no off switch, only an effort level written at
  the top of the conversation: lowering it to turn thinking off changed the
  conversation's first words, and the whole of it was read again whenever a
  step switched. The level now stays and the reply starts past an empty
  thought — "Red", "391", a line of verse — on both engines alike.
- **A GGUF in Unsloth's own looped layout is converted once, on its first
  load**, into the one llama.cpp reads, said on the model chip while it runs:
  about 20 seconds for 16 GB, and what it writes is the file Unsloth publish
  for llama.cpp, to the byte. Those files — the ones at the top of Unsloth's
  repository — loaded nowhere but Unsloth's own builds.
- **A looped model runs every pass on the GPU, with the context it can
  hold.** "Every layer" was counted from the file, 24, where llama.cpp makes a
  layer of each pass through the loop, 48: the repeats ran on the CPU, half
  the cache with them. The automatic context counted the cache of 24 layers,
  an eighth of what llama.cpp allocates for them.
- **A context the GPU cannot run is made shorter when the model loads, not
  failed on every reply.** On a Mac the automatic context fitted the weights
  and the cache to the GPU's working set and left out the buffers the
  context computes in — small for most models, but 11 GB for Inkling 2
  Mini's attention at 109056 tokens: it loaded, and every prompt then ran
  out of GPU memory and no reply came. A context that leaves the working set
  under 512 MiB is now taken as one that did not allocate, and halved; the
  model loads at 54528, and that is what it starts from next time.
- **NVFP4 weights run on a Mac's GPU.** Metal had no kernels for them, and a
  model whose experts are NVFP4 — Unsloth's quantizations of Inkling 2 Mini
  among them — ran its experts on the CPU: a minute before the first word of
  a reply, read at 57 tokens a second, written at 10. Now 210 and 22, every
  matrix product checked against the CPU's.
- **When an engine update and the bundled engine both refuse a model, the
  update's reason is the one you read** — the newer engine's. An Inkling 2
  Mini the update knew and could not load yet was reported as an
  architecture llama.cpp did not know, and to wait for a Chaty update. An
  architecture llama.cpp does not know now says that Chaty's engine updates
  bring it once llama.cpp has it.
- **Engine updates carry what upstream has not merged yet** onto upstream's
  newest — the Inkling fix and the Metal kernels above — until upstream has
  it. A fix that no longer applies holds that update back rather than ship
  llama.cpp without it; a speed-up that no longer applies or no longer
  compiles there is left out, and so is an architecture, whose models then
  open with the engine Chaty came with while every other model stays on the
  update. A model the update did not know used to set the update aside for all
  of them. Music engine updates go on arriving when audio.cpp drops a model
  the studio does not offer (Stable Audio Open 1.0).

### New architectures

- **SenseNova Loop 9B runs, with its reasoning, tool calls and pictures.** Its
  support is a pull request upstream llama.cpp has not merged; Chaty's engine
  carries it, its 32 layers read as the 56 passes it makes, each with a cache
  of its own. Thinking switches as Qwen 3.5's does, calls are its XML ones,
  pictures go through its mmproj. Each turn reuses the whole of the last; in
  Code mode it writes and edits, thinking on or off. On a Mac the mixing of
  its two streams — twenty normalising steps on every pass, for every token —
  was some seventy small GPU jobs each time, and the reply came in jerks at 11
  tokens a second; it is one job now, at 21, near Qwen 3.5 9B. Reordering the
  GPU's work had also let one of those values be overwritten before it was
  read; its answers now follow the CPU's as closely as other models' do.
- **Olala v1.0 mini runs.** Only its authors' own fork of llama.cpp ran it.
  Chaty's engine carries the architecture onto upstream — its Mamba-3 mixer,
  its attention and its experts with their Metal kernels — and writes what
  the fork writes, token for token, at 95 tokens a second on an M4 Pro. Its
  reasoning shows in the panel and its answer as the reply, its calls are
  read from its tools channel, and its effort ladder — low · medium · high —
  is offered. Thinking off is its `disabled` rung, the only thing that stops
  it reasoning; the rung is written at the top of the conversation, so
  switching thinking reads the conversation again once, and otherwise each
  turn reuses the whole of the last.
- **Raon-1, Dory and Maxwell-V1 run**, from pull requests upstream llama.cpp
  has not merged: KRAFTON's Raon-1-nano and Raon-1-mini, NVIDIA's
  Nemotron-Labs Dory — 72 layers out of a 4B model, its middle forty run
  twice — and Maxwell-V1-Flash, a 37B MoE. Maxwell's most-downloaded files
  name their pre-tokenizer otherwise than the pull request reads, and it routes
  each token to twelve experts, a count a Mac's GPU had no kernel for: the
  first prompt longer than a few words crashed the engine. Both handled; the
  three write and edit in Code mode, thinking on or off.
- **Unlimited-OCR-2 reads pages.** With its mmproj, a picture sent to it comes
  back as the page's text, a title as a heading, without the boxes and markers
  of its layout. It does one thing, and words written beside the picture —
  "read the text in this" — reached it as a prompt it was never trained on: it
  made up a sentence and repeated blocks until the reply ran out. A message
  with a picture now goes to it as the page alone — the GGUFs of the patch's
  own author included, whose template only joins the messages, and on which a
  picture sent alone stopped the engine.
- **On MLX: LFM3, Spark-X2.6, flint and Dory.** The MLX engine moves to a newer
  mlx-swift-lm, which carries LFM3, and to the tokenizer release that honours
  the `ignore_merges` rule LFM3's needs — it was refused as incompatible.
  Spark-X2.5 and X2.6 are mlx-swift-lm's own pending model, flint and Dory
  ports of mlx-lm's. The models that ran before write the same replies to the
  byte.
- **An MLX checkpoint packed at mixed precision loads.** One whose config names
  a single width — flint's int4, with its embedding at 8 bits — had every
  layer read at that width, and did not load; the width each layer was packed
  at is now read off its tensors, as mlx-lm reads it.
- **LFM3 on MLX keeps the reasoning of earlier turns**, as it already did on
  llama.cpp: its template drops it unless asked not to, and each turn with
  thinking on read the whole conversation again. And an empty vision
  configuration no longer makes a text model a model with pictures, loaded
  with a warning that its processor is missing.
- **The bundled llama.cpp moves to upstream 918fe46**, where the Inkling fix
  is merged. Engine updates carry these architectures onto upstream's newest
  until upstream has them, and leave one out when it no longer applies — its
  models then run on the bundled engine.

### Building against newer engines

- stable-diffusion.cpp's new C API — options set by name, pictures passed as
  tensors, results read back through a handle — is taken in stride: the
  image engine is built on it, its pictures the same to the byte as before,
  and the engine updates Chaty fetches go on building on either side of the
  change.

## v2.4.2 — Look closer (2026-11-14)

### Diagrams that always draw

- **A diagram wrong in a line or two is drawn without them.** A diagram a
  model writes is right almost everywhere: a subgraph never closed is closed
  where its indentation ends, an `end` that closes nothing is dropped, and a
  line Mermaid cannot read is left out — with a quiet note under the drawing
  saying how many (which ones on hover). A diagram drawn while it streamed
  never turns into its source and an error once it is finished, and one being
  written grows past a wrong line instead of standing still at it; only a
  diagram of which nothing at all can be drawn shows its source and
  Mermaid's reason. A subgraph's id in any script keeps its bracketed title.
- **Open a diagram larger.** Click it: it fills the window, fitted at first,
  zoomed with a pinch, ⌘/Ctrl + scroll or the buttons, moved by dragging, a
  double-click between fitted and actual size — and saved as SVG or PNG, its
  labels as real text other programs read.
- **A finished diagram keeps its code to hand** — its source, shown in place
  of the drawing, and a copy button, over its corner.

### What replies are made of

- **A finished page folds to what it looks like.** With long code blocks
  folded (Settings → Chat), a single-file page whose fence has closed shows a
  picture of itself and its title instead of its first lines of code — run
  once in a sandbox until its scripts have built it, then kept as a still, so
  a conversation full of pages is not a conversation full of pages running.
  Open it for the code, as before.
- **Tables copy as tables.** Over a table's corner: copied as cells, it pastes
  into a spreadsheet as one; or saved as CSV that Excel opens with its Chinese
  intact.
- **Code saves as a file** of its language — a page by its title.
- **A formula copies its LaTeX** when clicked.

### Finding your way

- **Find in the chat (⌘/Ctrl F).** Every match marked, the current one
  stronger, Enter and ⇧Enter (or the arrows) between them, a count of where
  you are. ⌘⇧F is the sidebar's search, as ⌘F is outside a chat.
- **Searching finds the place, not only the chat.** A chat opened from the
  sidebar's search opens at the first match, every match marked.
- **A chat opens where you left it** when you left it part-way through; at
  its end otherwise.
- **Every shortcut on one sheet** — ⌘/ (Ctrl+/), or the command palette.
- With many models, typing in the model menu finds one; Enter loads it.

### Taking a chat elsewhere

- **Export a chat as a web page** — the replies as Chaty draws them, code
  coloured, tables, formulas and diagrams, in the theme you use, without the
  app's buttons: one file any browser opens.

## v2.4.1 — Read along (2026-11-12)

### Reading as it streams

- **Answers fade in as they are written**, word by word — a character at a
  time in Chinese, Japanese and Korean — out of a soft blur, in chat and in Code mode.
  A model writing faster than the fade has its words come in at once. Only
  prose fades: tables, code, math and diagrams stream as they did. *Reduce
  motion* turns it off.
- **Nothing flashes while an answer is written.** A line that has not yet said
  what it is — a heading's underline or a rule being typed, a table before its
  divider row, display math not yet closed, a code fence's first backticks —
  waits for the next characters instead of showing for a moment as something
  else, at another size; bold, struck-through and inline-code text shows as
  such from its first word.
- **A Mermaid diagram is drawn as it is written**, growing line by line —
  inside a subgraph too — where it waited for the end or showed an error
  halfway. An error shows only when the finished diagram is wrong. It is drawn
  once a line and no more often than its drawing allows, so a large diagram
  no longer stalls the reply as it streams, and one already drawn shows at
  once when you come back to it.
- **A diagram that is right and misspelt is drawn.** What stops a diagram is
  almost always a label — `A[call foo(bar)]`, `B{price > 5?}`, a quote inside
  quotes, a subgraph's title with a space in it, a node named `end`. One that
  does not parse as written is tried again with its spelling put right, the
  text of every label kept; a diagram that is wrong either way still says so.
- **Diagrams follow the theme**, the system's included: under *System* on a
  light Mac they were drawn dark, their arrows hard to see.
- **Code is coloured as it streams**: an HTML page's script and style, and a
  comment or string over several lines, show as what they are while the block
  is written, not once it closes.
- **A screenshot's preview opens at its size** instead of a small box that
  jumped to the picture's height; one that cannot be opened says so.
- **Prompt processing reads the same everywhere**: the folded line and the ring
  show the engine's own percent, and the ring no longer flickers between 99%
  and 100% — in chat as well as Code mode, where its label now carries the
  same soft light as thinking.
- **A folded run's line counts match the changes card**: a run counts each
  file's net change, a file made and then edited counts as made, and a new
  file's lines are its lines (one more was counted).
- **Quieter diffs**: a changed line keeps the text's colour on a faint tint
  with a thin bar, only its + or − coloured, and counts show only what is not
  zero, with a true minus sign. Thinking shows the same soft light as a running
  step, instead of three bouncing dots.
- **One text size for the conversation.** Code mode's text is the size of
  chat's at each setting — it was a size smaller — and your own messages are
  the size of the replies, in chat and in Code mode, as is the box that edits
  one. The input refits when you change the size, without a scrollbar.

### Code mode that says where it stands

- **A program the machine does not have is said to be that.** `python: command
  not found` is not a mistake in the command, but a model reads it as one more
  failed try and reaches for the next spelling — on a machine with neither
  Python nor Node, a whole turn of failed commands for a page that needed no
  server to be looked at (issue #25). The first such failure now says it is
  the machine, once, and a command that starts that program again is answered
  without being run.
- **A local address nothing is listening on says so** — in the browser, and
  after a command that talks to it (`curl -s localhost:8080 | grep …` prints
  nothing either way) — and that a page in the workspace opens from its file.
- **A paused turn says where things stand.** When the model keeps making the
  same call, the turn pauses under the model's own few lines: what is done,
  what is stuck and why, what you can do. And **Continue** is a real second
  try — the first repeat after it is sent back with the reason, where it
  paused the turn again on the spot without a word.
- **Manual mode asks as a change begins**, as soon as the file is known,
  instead of once the model has written the whole file out. *Deny* stops the
  writing there; *Allow* lets it land when it is written; wait, and the whole
  change shows as it did.
- A tool written as a shell command (`browser_navigate file://…` in bash) is
  sent back as what it is.
- **A long page is no longer cut off mid-write.** A guard that stops a call
  running on after its last argument took a page's own closing tags
  (`</div></section></main>`) for the call's, when the content had been opened
  in a less common spelling, and cut the file there — the call went out with
  no content, again and again. And a write without its content is answered as
  the slip it is, never run: it used to be told, by the third try, that the
  same file was "already on disk", and went looking for a file that had never
  been written.
- After **Continue**, checking the work checks what was written before it.
  Every message starts a new record of changes, Continue too, and a check
  with no files named looked only at that one — "nothing has been changed
  this turn", about a page written a minute before.

### A card that is nearly full

- **An automatic context leaves the card room.** On Windows and Linux it took
  all the card had free after the weights but a sixth — and a card that full
  is one program away from the driver resetting it: a black screen in the
  middle of a chat, the model gone, and every reload after it slower (issue
  #25). It now takes half of what is free, 2 GiB kept at the least, and a
  model the card does not hold whole keeps 8192 — a load the crash guard had
  cut to half its layers used to ask for *more* context than the one that
  crashed. A context you set yourself is used as set.
- **Hybrid and sliding-window models get the context their cache allows.** The
  cache a token costs is counted the way llama.cpp lays it out: only the layers
  that keep one, at their own head sizes. Qwen3.5 and Qwen3.6, LFM and Gemma 4
  were counted as if every layer kept a full one — two and a half to nine
  times their real cost — and got that much less context, on a Mac as well.

### Engine updates

- **An engine update is always built for the Chaty that runs it.** A runtime
  pack carries Chaty's own code around its engine — for llama.cpp, the whole
  of how a model is loaded and run — so one built for an older release would
  bring that older code back. A pack is now used only by the release it was
  built for, and each release gets packs of its own within a day; until then
  the engine it came with runs.
- Daily engine updates build again against the newest llama.cpp and audio.cpp,
  both of which had moved the code Chaty's wrappers stand on.

### Windows and Linux

- **Downloads go to the models folder Settings shows.** On Windows that is the
  `models` folder beside the program when your models are there — an install
  on another drive keeps them on it — where downloads used to go to the app's
  data on the system drive. A folder you chose that is not connected stops a
  download with a message instead of filling the system drive.
- **The icon is sharp at every size on Windows.** The taskbar, title bar and
  Alt-Tab take the frame made for their size from the app, at the screen's
  scale, instead of one small picture stretched; and the small frames, 16 to
  48 px, are drawn for their size, their lines whole pixels instead of a grey
  haze.
- **Canvas and previews keep clear of the window's buttons** at any window
  size (issue #25); v2.4.0 did it for fullscreen only, and a docked canvas's
  close button sat under the window's.
- **The picture studio's ratio labels sit on one line** (issue #25).

### Small things

- **The sidebar folds away.** ⌘\ (Ctrl+\ elsewhere), the button beside the
  mode switch, or the command palette: the panel takes the window, for
  reading or a half-screen window, and stays that way until you bring it back.
- **A draft stays with its chat.** What you typed and did not send waits in
  that chat; it used to follow you into whichever chat you opened next.
- **↑ in an empty box.** In a chat it edits the last message you sent; in
  Code mode it brings back the last task you gave, to change a word and send
  it again; in the picture and music studios, the last round's prompt and
  settings.
- **An input method's Enter is its own.** Committing pinyin or picking a
  candidate with Enter no longer sends the half-typed message, renames a chat
  to its pinyin, answers the agent's question or runs a palette command
  mid-word. Editing a sent message sends with the key you chose in Settings,
  where it always took a plain Enter.
- **Code mode's header in a narrow window.** The model's size figures and the
  jobs badge's words give way first, then the model's name, and the
  workspace's name last — at half a screen it read "par…", with the jobs
  badge running under the model's chip and the + for another folder cut to a
  dash.
- **"Reload model to apply" appears when there is something to apply** — a
  load setting changed since the model was loaded — instead of always.
- A long chat title shows whole when you hover it in the title bar.
- Several files dropped on Code mode are all attached; only the first was.
- The model menu and the command palette name models as the title bar does,
  without ".gguf" on some and not others; the engines page's "last checked"
  reads in the window's language and the shape of the dates beside it.
- **Code sessions can be renamed** — double-click a title, as chats and the
  studios' sessions now can too. And a Code session keeps the title the model
  gave it: after a restart, the next turn in an older session put its first
  message's opening words back in its place.
- **Errors in one language.** A download refused by a mirror or by a network
  that blocks Hugging Face's CDN, and a chat or Code session that could not
  be saved, said so in Chinese and English at once; they now speak the
  window's language, as every other error does. And Hugging Face is spelt
  as Hugging Face spells it.
- The music studio's Chinese text is punctuated as the rest of the app is;
  the boxes that send with a key combination name the one this computer has
  (⌘ Enter on a Mac, Ctrl+Enter elsewhere), not "⌘/Ctrl"; the knowledge
  base's buttons all carry icons.
- **An empty workspace is called empty.** The agent's first look at a new
  folder said "directory" over nothing, then suggested searching and reading
  files that did not exist; it now hears there are no files yet and to start
  from scratch.
- **A page is checked by opening it.** Asked to check a web page it wrote, the
  agent is told to open it once in the browser, where it used to be told to
  find the project's tests and went round servers, curl and grep.

## v2.4.0 — Feel at home (2026-11-04)

### Looks like your system

- **The theme follows your system's light or dark** by default, and switches
  with it. Chaty used to start dark whatever the system was; a dark theme
  you had never changed now follows the system too, once — Dark is one click
  away in Settings → General if you want it back.
- **The native parts follow the app's theme**: menus, file dialogs, the
  system's scrollbars and the macOS window frame no longer keep the system's
  look under an app set the other way.
- **The window opens in its colours** instead of a flash of the other theme
  before the app has loaded.
- **Text size reaches Code mode.** The setting (now *Text size*) scales every
  message, answer, step, code block and the input, in chat and in Code mode
  alike. Code mode kept its own size before, and *Small* made it bigger.

### Long work, in the background

- **Progress shows on the Dock icon / taskbar button** while a model, a voice
  or an engine downloads, a model loads, or pictures and music are made.
- **The machine does not idle into sleep** while long work runs — a model
  downloading overnight, a picture batch, an agent's run, a long answer.
  Closing the lid or choosing Sleep still sleeps. On Linux it goes through
  the desktop portal, which says so and lets you override it.
- **Chaty asks for your attention when it needs you**: the Dock icon bounces
  once / the taskbar button flashes when the coding agent stops to ask for
  approval, a choice, a folder or a password, and when a long job or a long
  answer finishes while you are in another app.

### Keyboard and clipboard

- **Shortcuts**: ⌘N / Ctrl+N new chat (a new session in Code mode and the
  studios), ⌘, Settings, ⌘1 / ⌘2 chat / Code, ⌘F the sidebar's search, and
  Esc stops a reply. The command palette shows them, and so do the buttons'
  tooltips.
- **Paste a picture or a file into the input** — a screenshot, an image
  copied from a page, a file copied in Finder or Explorer — and it attaches,
  as a dropped one does: in chat, in Code mode, and as the image studio's
  starting picture.
- A file dropped on the window in Code mode attaches there. It went to the
  chat's input, out of sight.
- **The window's title is the conversation open in it**, so the taskbar, the
  window switcher and Mission Control tell your windows apart.

### More context on a big GPU

- **An automatic context window on Windows and Linux fills the GPU.** It was
  8192 tokens whatever the card; with the whole model on the GPU it is now as
  long as the memory left after the weights holds, up to what the model was
  trained for. A context the card turns out not to hold is halved before a
  layer comes off the GPU, so speed is kept first. A context you set yourself
  is used as set.

### Windows and Linux

- **The icon fills its tile** on the Windows desktop, taskbar and Start menu
  and in Linux launchers, like other apps' (issue #25). It kept macOS's
  margins and looked a size smaller.
- **Canvas in fullscreen keeps its buttons clear** of the window's own
  minimize, maximize and close.
- **Fedora no longer opens to a gray window** (issue #30, thanks
  @davidecelentano). WebKitGTK's Skia aborts on the COLRv1 Noto Color Emoji
  Fedora ships; Chaty leaves emoji fonts of that kind out of its own font
  setup and draws emoji with the CBDT Noto Color Emoji the AppImage now
  carries — still in colour. Your other programs keep your fonts as they are.
- **AppImage managers can update Chaty**: the AppImage carries update
  information, with a `.zsync` beside it on the release, for Gear Lever,
  AppImageLauncher and AppImageUpdate.

## v2.3.9 — Keep up (2026-10-30)

### Engines that update without a Chaty release

- **Settings → Runtimes** lists each engine Chaty runs models on —
  llama.cpp, stable-diffusion.cpp, audio.cpp and MLX — with the build it is
  on, and a newer one to switch to at a click, or by itself once **Update
  runtimes automatically** is on (it is off until you turn it on). On, it
  keeps every engine on its newest build without a click: it looks at
  launch, every hour and whenever the Runtimes page opens, and installs what
  is newer in the background, its progress on the engine's row. A new
  architecture that lands upstream no longer waits for the next Chaty.
- **Every day, each engine's newest upstream** — llama.cpp's newest build,
  stable-diffusion.cpp's, audio.cpp's and mlx-swift-lm's newest commits — is
  built into this release's own engine wrappers for every platform, and
  published only if it starts and answers. The list of them is signed, and a
  newer engine is checked before it is used: its SHA-256, then one start of
  it on your machine. It takes over the next time a model of its kind loads;
  a running one is left alone.
- **A newer engine that will not start is set aside** and the bundled one
  takes over by itself, for that model and from then on. **Use the bundled
  one** goes back at any time, and automatic updates leave that engine alone
  until a newer one comes; an app update that brings a newer engine than the
  one you chose wins over it.

### llama.cpp in a process of its own

- **GGUF models run in `chaty-llama`**, a helper beside the app, like the
  image, music and MLX engines already did — chat, pictures, speculative
  decoding and the knowledge base's embeddings alike. That is what lets it be
  replaced, and a crash inside llama.cpp — a GPU driver fault, a damaged file
  — now ends that process instead of the window. Ejecting a model ends it, so
  its memory comes back by construction.
- **Loading shows llama.cpp's own progress** instead of an estimate from the
  memory the app grew by.
- The vision projector no longer prints every one of its tensors to the
  terminal as it loads.

### MLX on upstream

- **MLX runs on upstream mlx-swift-lm and mlx-swift 0.33** instead of our
  fork of it: upstream's own support for Qwen3.5's multi-token-prediction head
  made the fork's one patch unnecessary. Speculative decoding on an MTPLX
  checkpoint is as fast as before — Qwen3.5-4B MTPLX draws 69 tokens a second
  against 40 without it on an M4 Pro — and a Qwen3.5 MTPLX checkpoint that the
  previous engine answered in garbage now reads properly.

### Linux

Thanks to @davidecelentano for both:

- **Open models folder works on Fedora**, and so does every other folder or
  link the app opens (issue #28). The AppImage no longer carries its own
  `xdg-open`, and the programs Chaty starts — the file manager, the browser a
  link opens in, agent commands and terminals, the automation browser, MCP
  servers — get your system's environment instead of the image's library
  paths, with which Firefox, Epiphany or git loaded the image's older
  libnss3, libssl or libgnutls and did not start. Each release now checks
  that a program the app starts sees nothing of the image.
- **Folders and files are picked with your desktop's own chooser** (issue
  #29): through the XDG Desktop Portal, Nautilus's on GNOME and Dolphin's on
  KDE, for Open workspace, Load from folder and every other picker. The GTK
  dialog stays for a desktop with no portal.
- **The AppImage starts under firejail** and other launchers that mount it
  themselves — one of its files could only be run by its owner — its icon
  shows in file managers, it is listed under Utilities, and `chaty://` links
  are registered with your system's own tools.

### Also

- **A Code session that would not delete now does.** A `chaty.db` copied
  over while Chaty had it open can come back with a session in its table but
  not in the index that finds it by id: the sidebar listed it, and deleting
  it removed nothing. Chaty checks its databases in the background at launch
  and rebuilds indexes that no longer match their tables; damage of any other
  kind goes to the error log.
- **On Windows, the hardware panel shows the VRAM in use** — what every app
  holds, as Task Manager counts it — where it read 0: the figure was Chaty's
  own window's, and the models run in a process of their own. Loading a model
  now also leaves room for what other apps already hold, instead of planning
  for the whole card.

### Building against newer engines

- stable-diffusion.cpp's newer `generate_image`, which hands back a result
  that owns its pictures, and audio.cpp's code moving around Chaty's progress
  lines are both taken in stride, so the daily builds compile on either side
  of those changes.

## v2.3.8 — Speak my language (2026-10-29)

### Image: FLUX.2 [klein]

- **FLUX.2 [klein] 4B and 9B, and their base checkpoints, load and draw.**
  A klein GGUF is the denoiser alone: it reads the prompt through a plain
  Qwen3 (4B for the 4B model, 8B for the 9B) and decodes through FLUX.2's own
  VAE, which FLUX.1's does not replace. Chaty used to take it for an unknown
  diffusion model and hand it to the engine as it was, which answered that a
  tensor was "not in model metadata" (issue #25). It now tells the model by
  the width of the text it takes in, offers the encoder and the VAE in the
  model's download, and draws at the settings it was made for: four steps at
  CFG 1 for the distilled ones, real CFG for the base ones. klein 4B Q4_0
  draws 1024×1024 in about 66 seconds on an M4 Pro. FLUX.2 [dev] is not set
  up yet; MLX builds of klein are still not run.

### LFM3, and llama.cpp v0.8.0

- **LFM3 and LFM3-VL load** (issue #27). llama.cpp moves to b11960
  (v0.8.0), which has Liquid AI's new architecture — and K2 Horizon too, so
  Chaty's own backport of it is gone. LFM3-VL reads pictures; both write
  their tool calls in the XML Chaty already speaks.
- **LFM3 reads on from its last turn.** It is a hybrid model, whose state
  cannot rewind, so a turn that came back to its template differently from
  how the model read it cost the whole conversation every time: its template
  writes the empty thought as `<think></think>`, not the way Chaty wrote it
  into stored turns, the opened thought had a newline added on the way out,
  and earlier reasoning was dropped unless the template was asked to keep it
  (`preserve_thinking`, which it now is wherever a template offers it).
  0% of each prompt reused before; 90–99% now, thinking on or off.

### Errors in the language you picked

- **Every error is in the UI's language.** The backend used to learn the
  language only once a coding turn started, so until then its messages came
  in Chinese whatever the UI said, and many carried both languages at once or
  only one. It now learns it before the window paints, keeps it for what is
  said at startup, and writes every message in that one language. What an
  engine says in its own words — stable-diffusion.cpp, llama.cpp, the music
  and MLX engines — comes after a line in yours, kept for a bug report. An
  image model missing its encoder or VAE says which, instead of a tensor
  name.

### Linux, and the store

Thanks to @davidecelentano (#24):

- **Linux picks one GPU and sizes for it.** Chaty asks Vulkan for the
  devices, prefers a discrete GPU over an integrated one, pins the choice
  before the engines start (`CHATY_VULKAN_DEVICE` picks another), and plans
  offload from the memory the driver says is free rather than the card's
  total. The hardware panel names the GPU as dedicated or integrated. Logs go
  under `XDG_DATA_HOME` when it is set.
- **Music plays in the AppImage**, which now carries the media framework
  WebKitGTK needs, and a track loads in full before it plays there.
- **The AppImage opens on Fedora** instead of a gray window (issue #26): it
  no longer carries its own libwayland-client, which a newer Mesa on the
  host cannot work with — the AppImage excludelist says as much — and every
  release now checks the image starts before it is published.

### Updates

- **The download of a new version shows how far it has got**, on the update
  button and in Settings → About alike, and says why if it stops. It goes
  straight to disk and is checked for its full size before it is opened.
- **Linux updates itself**: the new AppImage takes the old one's place. It
  used to be offered the Windows installer.
- **The store** has a Text generation filter (vision models included), a
  button to open a model on Hugging Face, and a fit hint that knows the GPU:
  on a dedicated card, whether the weights fit it or will share with RAM; on
  a Mac, an integrated GPU or the CPU, whether everything it downloads fits
  in memory with room to run. Image search also finds edit models and GGUFs
  of known families that carry no task tag.

## v2.3.7 — Show your work (2026-10-25)

### Code: what the agent is doing, as it does it

- **Tool calls fold into runs.** The calls between two things the model
  says are one line: while they run, what is going on now, tool by tool —
  reading a file, running `npm test`, opening a page, waiting for your
  approval — and once the model speaks again, what the run did: "Read 3
  files, ran 2 commands, 1 failed", a command that exited non-zero counted
  as failed and a call you turned down as not run. Opened, a run is its
  steps as they always were — thinking, cards, a write drawn as it is
  written — and folded it is that one line, thinking and all. On by default;
  **Settings → Code → Collapse tool calls** turns it off. The line over the
  input says the same, in both views, instead of "Running".
- **The model says what it is doing.** After each small step it says, in a
  sentence or two, what it did or found and what comes next. A model that
  thinks wrote that sentence inside its thought whatever it was asked —
  Qwen3.6 35B, sent to find a bug in a small project, made 8 or 9 calls
  without a word before its summary, every time — so it now rides in the
  call itself, as a `note` any tool takes, and shows like any other words.
  A turn's first call with nothing said, and a quiet one after two, is sent
  back once to be made again with one. On the same task: 35B 4 to 6 calls of
  8 or 9 with an update, never more than two quiet ones running; Qwen3.5 9B
  13 of 14; Gemma 4 26B 7 of 7.
- **What the model says with a call stays** — shown above its card, kept in
  the session, read back and found by the agent's history search, and in
  the exported trace, which also no longer missed the model's final answer.

### Code: permissions and plans

- **Five permission modes, as Claude Code has them**, picked under the input
  or cycled with Shift+Tab: **Auto** goes ahead with routine work and asks
  before what is hard to take back — deleting, pushing, publishing,
  deploying, killing processes, sending data out; **Manual** asks before any
  change; **Accept edits** lets file changes through; **Plan** researches and
  proposes; **Bypass permissions** lets everything through. Each session
  keeps its own, and a new one starts in Auto; the setting for auto-approving
  edits is gone. The allowlist, read-only commands and "allow for this
  session" hold in every mode but bypass; a folder outside the workspace and
  `sudo` still ask in all of them. Switching modes judges a waiting approval
  again under the new one.
- **Plan mode.** A planning turn researches, and its answer is the plan; under
  it, carry it out with edits accepted, approve each change, or keep planning.
  A change, a question or a todo list in its place is stopped as soon as its
  name is written — not after a whole file has been generated only to be sent
  back — and five such tries pause the turn rather than spin.
- **A message sent mid-run asks**: queue it for when the turn ends, or
  interrupt — the turn is stopped, wound down, and your message sent.
- **Folders granted outside the workspace are named to the model** on every
  turn; added from the top row, they were invisible to it until a call
  happened to ask.

### Code: fewer wasted steps

- **A file read a third time with nothing changed since** is answered from
  what was read: a model going round two files never repeats a call back to
  back, and so passed the identical-call breaker. An empty file now says it
  is empty — an empty result read as a failed read, and was read again.
- **A thought that goes round on digits is cut.** Gemma 4 26B on MLX opened a
  thought with "42327" over and over to the 24,576-token cap — twelve
  minutes, three times in one turn; a cycle of digits and marks is now caught
  a few hundred tokens in.
- **A slashed parameter opener is read.** Qwen3.6 35B wrote
  `</parameter=note>` for `<parameter=note>`, and the argument was lost.

### Browser

- **Tabs per Code session** — listed, opened, switched and closed; a tab a
  click opens is followed; each session keeps its own, and closing or
  deleting one closes only its tabs.
- **`browser_eval` runs as the console does**: top-level `await`, the last
  expression as the result, objects shown readably, and a script that never
  ends given up on instead of the browser restarted.

### Chat and the window

- **A long conversation opens in half the time** — a finished reply renders
  whole, not block by block.
- **The input's focus fades in**, a lift instead of a green ring.
- **The background tasks panel stays put** when its tasks are stopped or
  cleared, and **sessions grouped by workspace keep their dates** inside each
  group.

## v2.3.6 — Go the distance (2026-10-19)

### Long sessions on MLX

- **The context is held to what memory can carry.** An MLX model was given
  its whole trained context whatever the machine: Qwen3.6 35B-A3B (34 GB)
  on a 48 GB Mac got 262k tokens, and a long Code session grew its cache
  past the GPU's working set — past 100k tokens macOS paged GPU memory out,
  and decoding fell from 26 to 3 tok/s and stayed there. The engine now
  measures, on the model it has loaded, what its cache gains per token
  (attention layers grow, linear-attention and sliding-window layers do not)
  and holds the context to what the working set leaves beside the weights,
  as the llama.cpp engine already did, saying so when the model loads; the
  app compacts a session before it gets there. The same 35B now gets 90,112
  tokens: over the same eight-turn Code session it averaged 24 to 29 tok/s
  between 70k and the compaction at 86k, and 34 after it.
- **A long prompt is read in chunks that fit.** Reading a prompt takes
  scratch memory that grows with the context — 1.5 GB at 50k tokens for
  Qwen3.6's attention — and it alone could tip a long session over. The
  chunk size now follows the memory left: as before while there is room,
  smaller when there is not.
- **A step left unfinished no longer costs the whole conversation.** When
  a step ends with its tool call still open — an edit stopped because its
  old_string had stopped matching the file, a call the model never finished
  — Code mode closes the call before keeping it, and on Qwen3.5 and 3.6 with
  thinking on that turn no longer matched the tokens the engine held: the
  next step re-read everything, 302 seconds at 86k tokens. The engine now
  replays what the model wrote and reads only what was added.
- **A broken step stops the reply.** A forward pass that comes back as NaN
  (out of memory, an overflow) is caught before its token is shown: the
  reply stops with an error saying so and the spoiled cache is dropped, so
  the next turn starts clean instead of continuing from noise.
- **A model in a linked folder loads.** An MLX model linked into the models
  folder — kept on another drive, or shared with another app — was looked
  for through the link, found no weights, and failed to load.

### The context ring

- **Each conversation and Code session keeps its ring** — the last reply's
  share of the context window — after a switch and after a restart. It is
  that reply's: a model or context-size change leaves it as it was until the
  next reply counts again. A reply's speed and why it stopped stay beside it
  only until the conversation is left; one opened again shows its ring.
- **Chat's ring is Code mode's**: a ring and its share, the token counts on
  hover, in place of "ctx 12.2K/90.1K" spelled out — and amber from 70%, red
  from 90%, as in Code.
- **Deleting the open conversation or session clears its numbers.** A reply
  still running when it was deleted used to report after the reset and put
  the old tok/s and ring back; so did a stopped Code run.
- **Chat shows how far a long prompt has been read**, with the same ring Code
  mode has, in place of the cursor while nothing has been written yet — with
  thinking on too, where an empty "Thinking…" panel stood in its place.

### Web search and sources

- **No cap of six sources.** A web search gives every result on topic a
  number — its page's text where the page could be read, its snippet where
  not — in the search engine's order, for as long as they fit a quarter of
  the model's context window; before, it stopped at six however much room
  there was, and each search engine's list stopped at eight.
- **Sources sit under an answer as one line** — "wikipedia.org and 9 more
  sources" — that opens into the list: each source's number (the 【n】 in the
  answer), title, site and passage, a web page opening in the browser, a
  knowledge-base passage opening to its whole text. The chip row and its
  pop-up per source are gone.
- **An answer keeps its sources.** They were only on screen: a conversation
  opened again had answers citing 【n】 with nothing under them.
- **Pages and files read in their own character set.** A page that declares
  it only in its own markup, or not at all — many Chinese sites, in GBK —
  came through as rows of replacement characters, in the sources and in
  what the model was given; so did it in links pasted into a chat and in
  Code's web_fetch. Text files in a knowledge base or attached to a chat
  were read as UTF-8 or else GBK, whatever they were: Notepad's "Unicode"
  (UTF-16), Big5 and Shift_JIS files now read as written. A script inside a
  paragraph no longer comes through as a page's text.
- **A web page in a knowledge base is indexed as it reads** — its words, not
  its markup, scripts and styles, which came back as passages of source.
- **A PDF whose text layer is junk is read like a scan.** Text in a font with
  no Unicode map extracts as replacement and private-use characters; it was
  indexed as it came out, and is now read page by page instead.

### Model store

- **A model's README reads as it does on Hugging Face.** Its HTML — badge
  rows, centred banners, lists, tables, folded sections — is rendered, set in
  the app's own type, instead of being stripped to loose lines with every
  badge blown up to the full width, and a `[!NOTE]` or `[!WARNING]` is a
  callout rather than a quote that opens with the marker. It is the repo
  author's HTML, so it is cleaned to GitHub's allow-list first: no scripts,
  event handlers, styles or frames.
- **When Hugging Face cannot list models, the store still shows them.** Each
  list the store opens on — every format, task and order — is kept as it
  last loaded and shown, with a line saying so, when Hugging Face's listing
  fails; the music shelf keeps its official packages whatever happens. Where
  nothing is kept, the list says what went wrong, and that a repo pasted in
  still opens.
- **A bad moment at Hugging Face is tried again.** A gateway timeout or server
  error from its API is retried before the store gives up, and then it says
  the trouble is Hugging Face's, not the connection; a Hugging Face that
  cannot be reached at all points to the endpoint setting.
- Every model in a list shows when it was last updated again: Hugging Face
  stopped sending the date unasked, and the store now asks for it.
- A Hugging Face server error no longer reads as "repo not found" when a
  model is opened or downloaded, and an author's picture no longer stays
  blank for the rest of the session after Hugging Face failed to answer.
- **Set up for me** recommends Qwen3.6 35B-A3B on machines with room for it,
  in place of Qwen3.5 35B-A3B.

### Code

- **A Code session exports as a trace.** The download arrow at the top
  right exports the open session as JSON Lines, one record a line in the
  order things happened: each request, every tool call with its arguments,
  the whole of what it returned and its diff, the reasoning, the plan and the
  answer. The arrow follows the mode — in Code it is the session's, not the
  chat conversation open behind it.
- In Code mode the command palette's New starts a new session, and a
  conversation picked from it opens in chat.
- **Answers set like the rest of Code mode.** A Code answer took the chat's
  reading serif without the chat's markdown rules: headings at the
  browser's size, tables without borders, quotes as a bare indent, inline
  code without a ground. It is set in the app's sans now, with quiet
  headings, hairline tables, rules and quotes, and a code block without the
  highlight theme's own padding.
- **No emoji in what the model writes** — not in answers, not in the files
  it writes — unless you ask for them. The rule names "attractive" as no
  reason, which is what Gemma-4 26B took a request for an attractive README
  to be; and what the model is shown stops modelling emoji (the 📁/📄 of a
  folder listing, which Qwen3.6 35B drew a project survey with, the ⚠ over
  web results, the ⏱ of a timed-out check). On a README and a pros-and-cons
  task, three runs each on Gemma-4 26B and Qwen3.6 35B: no emoji in the
  answers; in the README files 0 and 0/0/6, against 12/7 and 12/13.

### Music generation

- **YuE2 instrumentals keep the voice out.** YuE2 sings even with empty
  lyrics, so an instrumental is made the way its makers make one: the model
  writes a score from the style and section tags alone, every note of the
  score's vocal melody is moved to its instrument part (harmony, meter, keys
  and sections kept, the result read back to prove it), and the music is
  played from that score with a style that asks for no voice. A score the
  planner cuts short at its limit is written again, and twice cut short, its
  whole bars are used. Measured with a vocal separator on 60-second pieces in
  eight styles, seed for seed: empty lyrics had a voice in 310 of 472
  seconds, in every piece; the instrumental in 45, and in half of them none —
  what is left is mostly wordless singing over a chorus. A piece made from a
  score — yours, or the one a rearrangement follows — keeps a copy of it, to
  open or rearrange again.

### The window

- **A mouse wheel glides on a Mac,** as it does in Chrome. Each notch eases
  the page over a few frames instead of jumping it in one, and a wheel kept
  turning carries the page in one movement rather than a pulse per notch;
  the page stops when the wheel does, with nothing coasting on. Trackpads and
  Magic Mice scroll as they did.
- **The arrow back to the latest message fades** in and out, instead of
  popping in and out of view, in chat, Code and both studios.
- **A narrow window keeps more of itself.** "Open workspace…" stays on one
  line, down to its folder icon where there is no room for the words; in a
  small window the sidebar gives way too, so the panel keeps room for its
  header; and the selection bar fits the narrowest sidebar in every
  language, its actions on a second line rather than over the count.
- **What scrolls under the top row fades under it** — Code's failed tool
  steps, the music studio's progress and the empty chat's suggestions
  painted over the row instead.

### Reliability

- **A document built to unpack to gigabytes is refused.** A Word, PowerPoint
  or Excel file is a zip, and one made to unpack to gigabytes from a few
  kilobytes — attached to a chat, read in Code or imported into the
  knowledge base — took the app's memory with it. A part past 256 MB, or a
  document past 1 GB, is now refused with a note saying so; an embedded
  image past 64 MB, or a PDF bitmap claiming more than 64 million pixels, is
  skipped. Ordinary documents read as they did.
- Formulas and their stylesheet come from the same KaTeX (0.19); DOMPurify,
  Mermaid and the Rust networking and TLS crates carry their security fixes —
  TLS (rustls 0.23.46) and its root certificates up to date, so downloads
  and web search no longer trust the distrusted emSign intermediates.

## v2.3.5 — Make it sing (2026-09-27)

### Music generation

- **Text-to-music models load, and the whole app becomes a music studio.**
  An audio.cpp GGUF is recognised by its own metadata when it is loaded —
  YuE2 (the Yue2-3B package: lyrics to a whole song, voice and band
  together), MiniMax Music 3, ACE-Step 1.5, HeartMuLa, Stable Audio 3 and
  MiDashengLM-Gen — and runs on [audio.cpp](https://github.com/0xShug0/audio.cpp)
  in a helper process of its own, `chaty-audio`: Metal on a Mac, Vulkan on
  Windows and Linux, with only these families compiled in. A GPU load that
  dies retries on the CPU by itself, and stopping a piece ends the helper,
  which hands back every byte of the model at once. Measured on an M4 Pro
  with 48 GB: YuE2 (Q4_0) writes and sings a 30-second verse and chorus in
  33 s — Whisper hears the lyrics back — ACE-Step 1.5 turbo (Q8_0) makes
  10 s in 13 s, Stable Audio 3 Small (Q8_0) 20 s in 1.2 s, MiniMax Music 3
  (Q4_0) 10 s in 2 min, HeartMuLa (Q8_0) 20 s in 34 s, MiDashengLM-Gen
  (Q8_0) a clip in 10 s.

- **A package is found whole.** audio.cpp publishes most models as more than
  one file — YuE2's main model beside its VAE and a `sidecars/` folder of
  configs and tokenizer, MiniMax Music 3 as a language model, depth decoder,
  flow transformer, condition encoder and vocoder with `config/` and
  `tokenizer/` folders. Pick the quantization you want; the rest is found
  beside it, and whatever is missing downloads in one click. The store has a
  text-to-music shelf: the official packages first, including those kept as
  folders of audio-cpp's multi-model repo, each download bringing its parts.

- **Sessions like the image studio's.** Music sessions in the sidebar —
  pinned, renamed, searched by the words inside them — each a thread of
  rounds: the style and lyrics as your bubble, the piece as the reply, with a
  waveform to play and seek, its length, seed and settings, and the same
  actions (again with a new seed, reuse everything, delete, save a copy).

- **Several rounds on one piece.** Each family's own edits of an earlier
  round: YuE2 rearranges a piece on its own melody (the score it wrote for
  it) with a new style or new lyrics, or continues it — from the playhead,
  remaking the rest, or from its end, making it longer; ACE-Step repaints a
  selected stretch or covers the piece in a new style; Stable Audio makes a
  variation at a chosen strength or fills a selected stretch in again. A
  score of your own (ABC) can be dropped in for YuE2 to follow.

- **Song, instrumental, or from a score.** Lyrics with one-click section
  tags, left empty for the model to write, or no singing at all, where the
  family can leave it out; the length is automatic or set, as a limit where
  the model decides when to end.

- **Watched as it is made.** A percentage made from the stages the piece
  actually goes through — writing the score, composing, rendering the sound,
  decoding — weighted by each family's share of the work, with how much music
  is composed so far, elapsed time and an estimate of what is left. It never
  runs backwards. audio.cpp says nothing while it works, so a small patch
  adds the progress lines the helper turns into these numbers.

- **Every setting, the recommended one first.** The common ones sit on the
  composer (planning, length, seed, steps and guidance), the rest in Settings
  → Music generation, grouped, each showing its recommended value and a way
  back to it; any option the engine reports beyond those is offered too.
  Settings → Music model holds the device, threads and the engine's own
  session options (weight types, attention, memory saving).

### A lighter frame

- **No title bar across the window.** The window is two columns: the
  sidebar on the frame, and the working area — chat, Code and the studios
  alike — running from the window's top, set off by one hairline. Over the
  sidebar sit the window's controls and a mode switch of icons, at the
  sidebar's edge and moving with it; over the working area, what is open
  (the conversation, the session, Code's workspace) and the model and the
  app's buttons, floating on the panel. The transcript passes under them and
  fades out, with no bar where the row ends. The sidebar is one width in
  every mode, and on a Mac the window buttons sit centred in the row.

- **Code's thinking and bypass switches sit under its input**, as the image
  studio's settings do; its workspace and background jobs are in the top
  row.

- **The working area runs to the window's edges** instead of stopping 8 px
  short of its right and bottom ones (#20).

- **Chaty draws its own scrollbars, everywhere** — lists, panels, menus, text
  fields, code blocks, the canvas preview: a thin rounded thumb that firms up
  under the pointer, in place of the system's in all but four places. The
  composer's fade no longer washes out the transcript's scrollbar. Tick
  boxes, number fields and a text field's resize grip are drawn by the app
  too, and the model store's dialog dims the window like every other dialog.

- **A narrow window keeps its buttons.** The top row gives way at the
  model's name, its size figures first, and Code's workspace keeps a few
  letters of its own.

- Settings → About says what Chaty is now.

### Live mode

- **Interrupt a spoken reply.** While Live mode answers, an Interrupt button
  joins End, fading in as End slides over. The reply stops, it is your turn
  at once, and the model remembers what it had said up to there — not the
  rest it had written, which nobody heard.

- **The light has no edge.** Swelling with a voice, it ran past the top of
  the canvas it is drawn on and ended at a straight line across the middle
  of the screen; it now fades out long before any edge.

### Sidebars

- **Several sessions deleted at once in Code and the image studio,** as the
  chat's conversations are (#20); the confirmation says their files go too.

- **Code's sessions can be searched,** as the chat's conversations are: by
  title as you type, and by what was said and done in them.

### Models

- **K2 Horizon's MLX quants load.** The ones on the Hub (mlx-community's
  oQ4e, the MLX-4/6/8bit ones) are mlx-lm conversions that store the experts
  stacked under mlx-lm's own name for them, and failed to load with a missing
  `experts` weight; they load now, with the low / medium / high rungs (oQ4e:
  30–36 tok/s on an M4 Pro).

### Reliability

- The window moves from its top edge whatever is over it — Live mode, a
  dialog, a menu's click-catcher — and a plain click still reaches what is
  there. On Windows, minimize, maximize and close stay above Live mode.
- The microphone opens while the audio device is changing mode — a Bluetooth
  headset going from playback to its headset mode — instead of failing with
  "The requested stream configuration is not supported by the device".

## v2.3.0 — Put to work (2026-09-25)

### Image generation

- **Text-to-image models load, and the whole app becomes an image studio.**
  A diffusion GGUF — Qwen-Image 2.1, Qwen-Image, Z-Image and Z-Image Turbo,
  FLUX.1, Chroma, Stable Diffusion 3, XL and 1.x — is recognised when it is
  loaded, by its tensors (files like unsloth's Qwen-Image-2.1 carry no
  metadata at all), and runs on stable-diffusion.cpp in a helper process of
  its own, `chaty-sd`: Metal on a Mac, Vulkan on Windows and Linux. A crash
  in a GPU driver ends the helper, not the app, and the load retries on the
  CPU by itself. Measured on an M4 Pro with 48 GB at 1024 × 1024: Z-Image
  Turbo draws in 2 min 51 s (8 steps), Qwen-Image 2.1 in 16 min 10 s
  (20 steps at CFG 6) — Chinese signage as legible as English.

- **MLX image models, on the MLX engine.** On a Mac, the image models
  published as MLX folders — mflux's saves of Qwen-Image 2.1, Qwen-Image
  (2512 included), Z-Image and Z-Image Turbo, FLUX.1 [dev] (Krea included)
  and [schnell], early saves included — load like any other model and run
  on `chaty-mlx`, the helper that already runs MLX chat models, with the
  studio unchanged: every sampler and scheduler, batches, redrawing from a
  picture, the step cache, the live preview, stop now or after this
  picture. On the same M4 Pro at 1024 × 1024: Z-Image Turbo in 1 min 45 s
  (8 steps; 2 min 51 s as a GGUF), Qwen-Image 2.1 in 9 min 0 s (20 steps
  at CFG 6; 16 min 10 s), FLUX.1 [schnell] in 1 min 10 s (4 steps),
  FLUX.1 Krea [dev] in 5 min 58 s (20 steps). The store's MLX shelf for
  text-to-image lists these saves, and one of a kind the engine does not
  run (FLUX.2, for one) says so before it is downloaded.

- **Sessions like the chat's.** The sidebar lists image sessions — pinned
  first, renameable, searchable by the prompts inside them — and each reads as
  a thread of rounds: the prompt as your bubble, the pictures as the reply,
  with the same actions (again with a new seed, reuse the prompt and every
  setting, delete). Each session keeps its unsent prompt, and a session is
  not tied to a model: switching image models carries on in the same one.

- **Drawn where you can watch it.** An overall percentage, the stage (reading
  the prompt, drawing, decoding), seconds per step, elapsed time and an
  estimate of what's left, over a live preview; stop now, or after the
  current picture of a batch. Every knob is there — size and aspect, batch,
  seed, negative prompt, steps, CFG, guidance, sampler, scheduler, flow
  shift — each on the family's recommendation until you change it.

- **Editing from a picture.** With a model that edits (Qwen-Image 2.1 with
  its vision encoder), each round's picture becomes the one the next prompt
  edits, and any earlier picture can be picked up again; other models redraw
  from a reference at the strength you set. Each round shows the round it
  came from.

- **The other files, found.** A diffusion GGUF is only the denoiser. Its VAE
  and text encoders are found beside it or among your other models, a
  missing one is a one-click download into the model's folder, and the store
  can fetch them with the quant.

- **Caches that skip work.** A prompt — and a reference picture — already
  encoded is not encoded again, so "again" and re-rolls skip the encoders
  (Z-Image Turbo: 1.03 s → 0 s). An optional sampling speed-up reuses steps
  that barely change: 2 of 8 skipped on Z-Image Turbo.

- Pictures are PNGs with the prompt and settings inside, filed by date.
  Everything goes on the GPU by default; the text encoder or the VAE can move
  to the CPU, weights can wait in RAM, and the engine's VRAM can be capped.

### Models

- **K2 Horizon, on both engines.** IFM's K2 Horizon (0.9B, 3.7B, 7B and
  MoVA-36B-A4B) loads as GGUF and as MLX. llama.cpp gains the architecture,
  backported from IFM's branch; the MLX side has an implementation of its own
  — grouped RMSNorm, sigmoid routing whose bias only picks experts, MoVA's
  routed value experts, the softplus attention gate. Its reasoning opens with
  tags of its own, which the effort ladder picks through the template, and
  with thinking off both engines close the thought the way its own template
  does. On the edit stress set: MoVA-36B-A4B (MLX 4-bit) 5/5, 3.7B MLX 5/5.

- **GLM-4.5 / 4.6 / 4.7 and MiniCPM5 tool calls.** GLM writes
  `<tool_call>name<arg_key>…`; read as JSON, the fallback for a template Chaty
  did not recognise, a GLM call was no call at all. MiniCPM5 writes
  `<function name><param name>` with CDATA values. Both are read, taught,
  closed and streamed now: GLM-4.7-Flash 5/5 on the edit stress set,
  MiniCPM5 0/5 → 4/5.

- **Templates rendered as they were trained.** llama.cpp does not run a
  GGUF's Jinja template: it recognises the family by substrings and prints
  its own version, dropping whatever the template did beyond it. MiniCPM5's
  official GGUF writes its own BOS in the template, and rendered the built-in
  way had none and answered in fragments (#20). Templates are now rendered
  with minijinja in an environment that behaves like transformers', and used
  only for a model whose rendering really differs from the built-in one:
  MiniCPM5-1B 0/4 → 2/4, Llama 3.x gets its date header, Phi-4 stops being
  fed Phi-3's format, EXAONE 4 13/20 → 16/20; every model whose built-in
  rendering was faithful is byte-identical to before.

- **A refused model says why.** llama.cpp's log was thrown away, so a refusal
  came back as a null pointer and the reason was guessed from the header — an
  unsupported quantization was reported as "does not know the architecture
  qwen35" (#20). The reason now comes from what llama.cpp said, the notice
  keeps it whole, and the MLX engine's refusals are explained too.

- **MLX models stop cleanly.** The MLX engine seeded its repetition penalty
  with the prompt's last twenty tokens — the turn's own markup, and for GLM
  the very token it must write to stop; GLM-4.7-Flash could not end a turn at
  the default 1.1 and misread its own question. The penalty sees only
  generated tokens now, as llama.cpp's does, and logits are sampled in fp32.
  Every MLX model was a little less able to stop.

- **MLX: emoji no longer double.** Text streamed by grapheme cluster sent a
  cluster that grows as its parts arrive (☀ + a variation selector) twice.

### Code mode: edits

- **An edit that cannot land is stopped while it is being written.**
  old_string is checked against the file line by line as it streams; once a
  written line is in no place in the file, generation stops before
  new_string, and the model gets the report the finished call would have
  earned, with the closest lines.

- **Retyped old_strings land where they clearly mean.** Whitespace, escapes
  written out, line numbers copied in, a line or two misremembered, a
  whitespace class written as a pattern (`\s+`) — matched in tiers and taken
  only where one place clearly wins; the lines the model did not mean to
  change keep the file's own spelling.

- **Several edits to one file** written against the text before any of them
  are rebased onto the edits before them, and the same edit named twice is
  done once. An edit with no new_string at all is refused instead of deleting
  what old_string matched; write_file with no content field no longer empties
  the file.

- **Makefiles.** New lines follow a tab-indented file, and a recipe line
  written flush left gets its tab — a recipe with spaces is a syntax error the
  model cannot see in what it reads back.

- **The rest of a long diff opens.** A step card showed a long diff's first
  400 rows and "rest collapsed" as dead text; the line now opens the rest, on
  a step card and in a turn's changes. A file too big to keep whole on its
  card has its whole diff kept beside the session, fetched when asked for.

### Code mode: calls as models write them

- Mixed XML styles, arguments written as their own opener (`<path=a.ts>`),
  `<parameter>` tags with no name, stray spaces in argument names, structured
  arguments written as JS or Python literals, a reply that is nothing but a
  JSON call — each was an "empty-argument call" in a real run, and each is
  read now. When an argument still cannot be read, the correction shows the
  model the line it wrote.

- **A call written inside the reasoning** runs when the thought stopped at it
  (Qwen3.5 does this), is drawn as a live card, and no longer shows as a wall
  of tags in the thought; a call made after the thought is the one run, and
  one the thought only quoted is not.

- **Sampling is shared with chat, all of it but temperature.** Top-p, top-k,
  min-p and the repeat penalty used to be hard-coded in Code; now they, the
  max length (which caps each step, never below 512) and the stop sequences
  come from Settings → Sampling. Code keeps its own temperature, and its
  separate per-step limit is gone.

- A workspace reached through a symlink (macOS's /var and /tmp, a linked
  projects folder) refused absolute paths to folders not yet created — the
  model was told the user had denied access to its own workspace. The
  read-only judge let `git diff --output`, `git reflog expire`, `tree -o` and
  `xxd -r` through without asking. `glob` with an absolute pattern searched
  outside the workspace. The Rust leg of validate_change passed its test
  filters where cargo reads options, and ran nothing.

### Chat

- **What the next message will use is in view.** A quiet line above the
  composer names what is on — thinking (with its rung), web search, the
  knowledge base, web design, read-aloud — each with its own way off, beside
  the last reply's token stats (#18).

- **Code blocks stay up while a fast model writes.** A streaming reply was
  re-rendered whole every frame, re-highlighting every code block. It is
  rendered block by block now, the block being written line by line: frame
  p95 23–28 ms → 18–19 ms.

- **Skill files named in any script.** A Chinese file name fell back to
  `skill`, and several such files overwrote one another (#18).

- Knowledge-base keyword search indexes every script — kana, Cyrillic,
  accented Latin, Indic marks, full-width letters.

- **Several conversations deleted at once.** The tick box at the end of the
  sidebar's search (or a Ctrl/⌘-click) starts a selection, Shift-click ticks
  a run, and one confirmation deletes them all (#20).

- **Scrolling up while a reply is written stops following at once.** The
  transcript was pinned to the bottom with a smooth scroll on every frame, and
  a wheel-up lost to the glide still heading down — it took several turns of
  the wheel to get away (#20). The reply is pinned instantly now, and a
  wheel-up stops any glide in flight.

### Settings

- **Regrouped.** General and Appearance; Chat, Knowledge base and Voice;
  Model and Sampling; Code and Skills & MCP; Data and About — and with an
  image model loaded, Image generation and Image model in place of the ones
  only a language model reads. Long pages are split under small headings, and
  a category opens at its top.

### Look and feel

- **A quieter, more finished look.** The window is one frame with the working
  area inset in it; Instrument Sans and JetBrains Mono, bundled; the composer
  floats; conversations are grouped by recency, their titles no longer cut
  short by hidden row actions; code blocks get a header; step cards join into
  one list, success ticks go quiet and only failures take colour. The status
  dots, the breathing pulse and the green spinners are gone, and the accent is
  kept for the primary action and real states. Code mode's top bar belongs to
  its panel, and its running status sits inside the composer, clear of the
  transcript's fade.

- Menus are the app's own throughout — the model store's filters and the
  image studio's pickers were the OS's — and open upward when there is no
  room below.

- **Edges that line up.** The working area stands the same distance from the
  frame on every side, its top level with the sidebar's first control, and the
  sidebar's footer rule that stopped at its edge is gone. Corners are smaller
  — cards and menus 10 px, panels and fields 8 px — with the composer and the
  pills left round. The title bar's model chip and mode switch and the
  sidebar's fields take the panel's tone instead of fading into the frame, and
  menus stand off the page, the cream palette's by a step more (#20).

- **A narrow window keeps its buttons.** The title bar gives way at the
  model's name, and below 900 px the mode switch keeps only its icons; on
  Windows, minimize, maximize and close were pushed out of the window (#20).

- **Live mode, redrawn.** In place of the green orb, a band of soft light
  along the bottom follows the conversation — rising with your voice while it
  listens, drifting while it thinks, brightening with its own voice as it
  answers — under the reply as a large caption, with one round button to end.

### Reliability

- Two models could load at once: one load at a time now, front and back.
- A GGUF named outside ASCII crashed the model list.
- The Jinja comment stripper could swallow the template between two comments.
- A vocabulary without a BOS aborted the process (GLM-Edge).
- An MCP call returning after its server reconnected put the dead
  connection back; MCP servers connected only in sessions with a picture.
- Switching sessions while a turn was being prepared wrote the old session's
  messages under the new one's id; a page rejoining a turn in flight could
  stay busy for good.
- Two sends in quick succession could start two turns; stopping during a
  summary was swallowed; deleting the conversation being answered left a
  search running.
- An interrupted OCR or MLX download could leave a model that looks whole
  and never loads.
- Forty-two commands that can take a while — knowledge-base search, grep and
  glob, the model list, the microphone permission wait — ran on the main
  thread and froze the window.
- Windows: console output that is not UTF-8 is read with the machine's own
  code page.
- A voice model downloading on a slow line could only be waited out: its bar
  now says which model is coming and its × stops it. A stretch without Chinese
  inside a Chinese reply no longer fetches the English voice (300 MB from
  GitHub) to read a few words, which read as the Chinese voice downloading
  again (#20).
- The window could not be moved while a model downloaded, and a dialog's
  backdrop covered the window buttons on Windows (#20).

## v2.2.2 — While it runs (2026-09-17)

### Code mode: commands that ask for input

- **A command that stops to ask is answered instead of failing.** A command
  got nothing on its input, so `[y/N]`, `Password:`, `rm -i`, `input()` or
  `read -p` either failed at once or sat until the timeout. Its input is now a
  terminal, and a command that stops on a question — or switches its terminal
  to reading keys — moves to the background the way a dev server does. The
  model is told what it asked and answers with the new `bg_input` tool: a line
  of text, or keys such as down, enter and ctrl-c. A command that reads input
  nobody asked for still gets the end of it after a quiet spell, and test
  runners keep an empty input so they do not turn into watchers. Questions
  written in Chinese (`？`, `：`, `（是/否）`) are recognised too.

- **REPLs, editors and project scaffolders run in a terminal of their own.**
  `python3`, `node`, `sqlite3`, `psql`, `vim`, `npm create`, `npx create-*` and
  the like start in a pseudo-terminal (ConPTY on Windows), and the model reads
  back what the terminal shows. A menu drawn with arrow keys is reported as
  waiting for keys, so the model moves through it rather than typing an
  option's name. Background jobs started with `bash_bg` take input too.

- **Models find their way to typing.** Without `bg_input` in the tool list, a
  model that already knew a command wanted answers had no way to give them:
  Qwen3.6 35B ran out its 12 minutes on `npm init` and on a Python REPL, and
  edited a menu program's code to get round it. With it, the same runs took
  56s, 20s and 21s, all by typing. When a program fails for want of a terminal,
  or answers piped into it go wrong, the result says to run it as written; a
  tool call written as a shell command is sent back as a tool call.

- **Commands run in bash.** The tool is called bash but ran `/bin/sh`, where
  `echo -e "Ada\n36" | python3 ask.py` answered "-e Ada" and the model reported
  success. Commands now run in bash wherever it is installed, with `echo`
  still expanding escapes as before; a `BASH_ENV` from the user's environment
  no longer runs first.

### Code mode: edits as they happen

- **Writes and edits are drawn while the model writes them.** The step card
  appeared only once the call had run. It now appears as the call starts —
  "writing"/"editing", then "wrote"/"edited" — and follows the file the way
  Canvas follows a patch: the block the model is copying out to replace is
  found and lit, the replacement is written into it in place with the old
  lines not yet reached dimmed, and the view moves on to the next block, in
  the order the model wrote them. A call that is stopped, or never runs,
  takes its card with it. Settings → Code can keep these cards folded.

- **write_file writes what it is given.** A rewrite of an existing file was
  sometimes refused and sent back to edit_file; measured, that mostly derailed
  the model into failed edits of a file it had already written.

### Code mode: thinking, and the cache under it

- **Gemma 4 on MLX reasons again.** It opened its reasoning channel and closed
  it again having said nothing — in code mode every turn, in a chat once the
  conversation had grown (measured: 2 of 8 turns reasoned, none after the
  second). While a thought is still empty the marker that would close it is
  off the table now, so the model has to say something before it may stop;
  a model that reasons never meets it, and the rule is gated to that family.
  Chat and code both: 12 of 12 turns reasoned, with cache reuse untouched.

- **A stopped turn stops thinking.** Tokens already on their way kept arriving
  after the stop and put the thinking panel back up, spinner and all. What it
  had thought is kept, collapsed, and nothing new is reported.

- **A turn is recorded as the model wrote it.** Three recovery paths stored a
  trimmed copy of the model's own turn — a plan-prose intercept, a runaway
  reasoning gate, a think budget — and on the Qwen3.5/3.6 family, whose cache
  cannot be rewound, a transcript that no longer matches the tokens the engine
  holds is not a trim but the loss of the whole conversation: measured at 0%
  reuse against 99% for the same turn stored whole, with nothing on screen to
  say why. The compaction summariser also ran on the conversation's own cache
  and now has its own, as chat's side generations do.

### Code mode: reading files, and the shell commands run in

- **Several files are read in one call.** Reading five files cost five rounds,
  each re-sending the whole prompt and the whole transcript to ask for one
  more. `multi_read` takes a list and returns them together; a file it cannot
  read is named on its own and the rest still come back, with the call marked
  failed so the model does not read past it. The card counts them (`read ×5`)
  and, opened, shows exactly what the model was given.

- **The shell commands run in can be chosen.** Windows ships `cmd`, and models
  write Linux and bash commands into it (issue #19). Settings → Code now lists
  the shells actually installed — Git Bash, PowerShell 7, Windows PowerShell,
  or bash/zsh/fish on macOS and Linux — and runs commands in the one you pick.
  The default is unchanged, and a shell that is no longer installed falls back
  to it rather than leaving commands unrunnable.

### Code mode: sessions the agent can read

- **The agent can search its own record.** A session's transcript outlives
  what the context window can hold, and until now everything compaction
  dropped was gone as far as the model was concerned: asked what had been
  decided earlier, Qwen3-8B searched the workspace's code five times and then
  the web, for an answer two messages up its own transcript. The new
  `search_history` tool reads that record — this session beyond what is still
  in front of it, one session in particular, or all of them — and a compaction
  now says the originals are still searchable. The words are scored rather
  than all required, since a model searches with a sentence, and Chinese is
  matched without needing spaces.

- **The record reads back, not just searches.** A search says where something
  was said; `read_history` reads it — a whole session, or one turn of it, with
  every tool call that turn made listed and marked done or failed, and any one
  of those calls opened in full when the model asks for it by the handle the
  listing gave it. Tool calls are part of what a search looks through now, so
  "which session did we talk about the database schema in, and what was said"
  is one question with one answer: the search covers this session and all the
  others and groups what it finds by session.

- **A session can be pointed at another one.** Typing `@` in the composer now
  offers your other sessions as well as the workspace's files. Picking one
  attaches it to the message: how it opened and where it got to ride with the
  question, and the agent can search the rest of it.

- **A session opens at its end, and getting back there is one click.**
  Switching sessions kept the previous scroll position, and scrolling up left
  no way back down — Code mode now behaves like a chat, with the same
  back-to-bottom button, which appears only while the end is really out of
  sight: a transcript shrinks without anyone scrolling when a thinking panel
  folds away, and the button used to be left behind over short conversations.

### Code mode: sessions and background jobs

- **A new session starts clean.** A pause from the last session ("the same
  call three times in a row") was carried into the next one, whose model then
  reasoned about the other session's steps. A turn that was stopped could
  still finish winding down after the next one started, clear that run's
  approval dialog and leave it waiting on an answer that could not come.

- **Servers left running when Chaty was killed are stopped.** Quitting by
  signal, a crash or an update skipped the cleanup, and a stopped server kept
  its port: a new session starting it again was told the address was in use.
  Chaty now stops its jobs on termination and at startup, and a port that is
  taken names the process holding it.

- **LFM2's tool calls no longer show in the reply.** The markers were removed
  and the call itself was left in the text.

- **Skill files can be imported, several at a time.** Settings → Code →
  Skills imports third-party `.md` skills (a `SKILL.md` included); hold Ctrl
  (⌘ on macOS) in the file dialog to pick more than one, as the dialog now
  says. A skill without a name or description gets them from its file name and
  first line.

- **An approval dialog is not denied by a click outside it,** and a tall one
  fits the window with its command scrolling.

### Chat

- **Long chats with web search or the knowledge base resume from the cache.**
  The date line and search results added to a question were not kept with it,
  and the chat title and the search-query rewrite ran on the conversation's
  own cache, so every turn read the whole conversation again. On Qwen3.6 35B
  (MLX) and Qwen3.5 4B (GGUF) with search on, reuse went from 0% to 96–99% a
  turn. Side generations use a small cache of their own; on GGUF that holds
  about 0.6 GB for a dense 8B model.

- **Stop works while a search is still running.**

- **Opening a conversation shows its end without scrolling through it.**

- **One-click setup keeps its downloads when its dialog is closed,** and a
  click outside no longer closes it.

- **One green dot, not two.** The dot beside the wordmark in the title bar
  said the same as the one beside the version in the sidebar, which names the
  loaded model; the title bar's is gone. (macOS, which hides the wordmark for
  the traffic lights, never drew it.)

## v2.2.1 — In the model's own words (2026-09-14)

### Code mode: tool calls in the model's own format

- **Tool calls are written the way the loaded model was trained to write
  them.** Chaty asked every model for one line of JSON. Qwen 3.5, 3.6 and 3.8
  were trained on an XML form, and Gemma 4 and LFM2 each on their own, so a
  long edit came back as broken JSON — a quote or a newline left unescaped —
  and was rejected, rewritten and broken again, round after round. Chaty now
  reads the format from the model's chat template and teaches that one: in
  the system prompt, the tool list, every hint and every correction. A family
  whose template names no format gets XML; Settings → Code picks a format by
  hand or changes that fallback. On a 243-line page edit, Qwen3.5-4B went from
  giving up with 79% of its output wasted on rejected calls to finishing with
  none wasted.

- **Gemma 4 keeps its own format for the whole turn.** Each of its calls was
  kept in the history with a JSON copy after it, so from its second call on it
  wrote JSON. The call is now kept as the model wrote it, and the notes Chaty
  adds — plan echoes, skill hints, the memory tool's and MCP tools' argument
  help — are written in the same format.

- **Gemma 4's calls are read as it actually writes them.** It puts text in
  single quotes, writes the objects inside an array as JSON, sometimes puts a
  whole file after `content:` with no delimiter, and in its thought quotes the
  example it was shown before making the real call. Each of these was rejected
  as a broken call — eleven times in one run of the 26B, seven in one of the
  E4B — and all of them are now read.

- **An argument name in quotes is still read.** `<parameter="path">` was
  taken for a different argument, so a model that had written the path was
  told, round after round, that it was missing.

- **A call that keeps writing after it is done is cut and run.** A small
  model could follow a finished call with the same closing tag thousands of
  times, to the end of its output budget, every round. The stream is now cut
  there and the call runs.

- **A broken tool call is explained, and four in a row pause the turn.** The
  correction said only that the call was invalid; it now says where it broke:
  a string that ends mid-argument, the place the JSON stops parsing, an
  unfinished XML block, or a made-up call such as `<task_complete>`. Only an
  identical repeat counted toward the stop, so a call broken a different way
  each time never tripped it.

- **edit_file finds text retyped with different indentation.** When an
  old_string matches nowhere, a single match that differs only in the
  whitespace around each line is taken and re-indented to the file — with
  replace_all set too — and so is one written with escapes such as `\n` in
  place of the real newline. An old_string that never arrived is reported as
  missing; it was called "identical to new_string", and a model that believed
  it stopped using the tool.

- **browser_read reads the element a selector names.** It ignored the
  selector and returned the whole page, so an agent checking one element read
  the same page round after round. It now returns how many elements match,
  with each one's text and HTML, and says so when none do.

### Models

- **The first picture in a conversation no longer re-reads the whole of it
  on GGUF.** Moving from text to images threw the engine's cache away, and a
  Qwen3.5 model cannot keep part of one, so the turn a picture first arrived —
  a chat that had been talking, a code turn's first screenshot — read every
  earlier turn again before looking at the image. It now continues from where
  the text left off.

## v2.2.0 — Closer to the question (2026-09-13)

### Voice, web search and citations

- **Voice models download through the HF endpoint in Settings.** They went
  to huggingface.co or GitHub directly whatever the setting said, so where
  those are out of reach a mirror such as hf-mirror.com did not help, and
  every press of the mic ended in a timeout. Speech recognition and the
  Chinese voice now come from pinned Hugging Face snapshots through the
  chosen endpoint, file by file, with the GitHub release archive as the
  fallback; the English voice, which only GitHub carries, keeps it.

- **A voice model that cannot download says what to do.** The error named a
  URL and "operation timed out". It now says which source failed and why,
  points at the endpoint setting, and lists the files to fetch by hand, where
  from, and the folder they go in — which Settings → Voice now opens. Read
  aloud reports the failure too, instead of doing nothing.

- **A voice model's first download shows its progress.** It ran behind the
  mic's spinner with nothing else to see — about 160 MB for speech
  recognition, many minutes on a slow line — and looked hung. A notice above
  the composer now gives the percentage and the megabytes until it is done;
  live voice chat and read aloud show it too.

- **Speech recognition writes Chinese in Simplified characters.** Whisper,
  trained on a great many Traditional subtitles, mixed Traditional
  characters into Mandarin — 麽 for 么. Transcripts are now converted,
  word by word rather than character by character, so 著名 stays as it is
  while 看著 becomes 看着; Japanese is left alone.

- **Web search and thinking can be on together.** Turning one on used to
  switch the other off.

- **Search results about something else are dropped.** Where DuckDuckGo is
  unreachable the search falls through to Bing, which answers a scraper with
  confident results for some other query — a question about Outer Wilds
  (星际拓荒) came back with StarCraft (星际争霸). A result must now echo the
  question's own words to reach the model — most of a name, not a fragment
  it happens to share, so 星际 alone no longer lets StarCraft through for
  星际拓荒; when none does, the answer says it found nothing relevant
  instead of citing the rest.

- **Every source the model was given is shown, and only those are cited.**
  Results whose page could not be read are passed on with their snippet and
  get a chip like the others; the prompt states how many sources there are,
  and a citation number past them is no longer printed.

- **Hovering a source near the right edge no longer makes the conversation
  jitter.** Its preview ran past the edge and gave the conversation a
  horizontal scrollbar; on Windows, where scrollbars take room, that moved
  the source out from under the pointer, which closed the preview and
  removed the scrollbar again, over and over. The preview now stays inside.

### The knowledge base answers the question asked, and reads scans

- **A short question is no longer taken for part of the document.** The
  passages found for a question went into the message ahead of it, with
  nothing between the two, so a question of a word or two read as the last
  line of the passages: the model summarised them, or went back and answered
  the previous question — sometimes contradicting its own earlier answer.
  The question is now set apart and named. On a real Qwen3.5 model, asking
  "官方站" after two other questions was answered directly 2 times in 12 —
  the other ten summarised the passages; now it is answered 12 times in 12.
  On the 9B model the reporter uses, it answered the previous question 2
  times in 6 and this one only 3 times; now 6 in 6. Web search answers get
  the same.

- **A scanned PDF is read page by page.** A PDF with no text layer was said
  to be read by the vision model; in fact at most six of its images were
  described, and without a vision model it was refused as "almost certainly
  a scan", with no way forward. With a vision model loaded, every page is
  now transcribed, in order and in its own language, scaled to what the
  model can take, with progress per page; without one, the message says
  which kind of model it needs. Black-and-white scans stored as one bit a
  pixel are read too.

### A page you walked through counts as checked

- **The wrap-up check no longer asks for a run after a walkthrough.** A
  turn that changed page code and then clicked through the page in the
  browser was still told the code "changed after the last run" — sometimes
  twice, the second time ordering a validate_change — and a small fix
  after the walk drew "no browser walkthrough", which was not true.
  Walking the local page now counts as running its code and as exercising
  its functions — whether the turn opened it or reloaded the one an earlier
  turn left open — and a page behind `python3 -m http.server`, whose banner
  never reached the agent, counts too. What still stops a delivery: code outside
  the page that never ran, a build that failed and was never fixed, pages
  browsed on the web rather than the one being built, and page edits made
  after the walk. On the webapp bench the false stops went from two to
  none on an 8B model, and its runs took a third fewer steps.

- **The browser's console starts over when the page reloads.** It kept
  every line from every page the session had shown, so after a fix and a
  refresh the agent read back errors the page no longer threw — one
  session refreshed three times and got the same SyntaxError each time.
  A reload or a move to another page now clears it, as Chrome's own
  console does; changing routes inside one page doesn't. On a page that
  logs a lot, the newest lines are the ones kept — past 200 lines the
  latest error used to be dropped.

### What the agent was given, in full

- **An opened step card shows what the model was given, word for word.**
  It showed the first 6,000 characters of the tool's output, without the
  notes the agent adds for the model, so a large file read or a long command
  output ended in a line saying the model had received the rest. Opened, a
  card now shows the model's text whole. It is kept with the session, apart
  from it so a long session stays light, and deleted with it.

- **read_file reaches the end of a large file.** A file was cut at 400 KB
  before its lines were counted, so nothing after that could be read at any
  offset, and the line total the agent was told was the cut's — with nothing
  to say the file went on. The whole file now pages through, with its true
  total. A line past 4,000 characters is still cut, but now says so and how
  long it is; with edit anchors on, its anchor matches the line on disk, so
  an edit to it no longer fails.

- **A binary file in a tool's output no longer breaks the session.** A
  `cat` of a binary file returned thousands of NUL bytes, which the engine
  cannot take: that turn failed with "nul byte found in provided data", and
  so did every turn after it, the output being part of the history. NUL
  bytes now reach the model as ␀, with a note that the output was binary —
  a session already stuck this way works again — and read_file says a file
  is binary instead of reading it out.

### Chat: copying, pictures, and a thought that ends

- **Right-click copies the message under the pointer.** The menu's Copy was
  greyed out unless some text had been selected first, which read as copy
  not working at all. With nothing selected it now reads "Copy message" and
  copies the message clicked, as the message's own copy button does — in
  Code mode too.

- **A picture in a message opens full size.** Clicking one did nothing; it
  now opens the preview Code mode's screenshots use, with a save button.

- **A reply stopped mid-thought no longer says it is thinking.** Stopped,
  or ended by an error, while it was still reasoning, it kept "Thinking"
  and its dots running for good, and the error was shown inside the
  reasoning. The reasoning now reads as finished and the error sits below
  it.

### Settings, the tray and approvals

- **Settings shows the models folder that "Open models folder" opens.**
  With no folder chosen it showed where downloads go, while the button
  opened the first folder that already held models — on Windows, often the
  `models` folder beside the program — so the path and the button
  disagreed.

- **The tray icon on Windows and Linux fills its slot.** It was the app
  icon with its transparent margin, drawn a quarter smaller than the icons
  beside it; it is now cropped to the square.

- **A command awaiting approval is shown once.** The approval dialog
  printed it twice, the second time where an explanation would go.

- **The Windows installer speaks Chinese on a Chinese Windows.** It was
  English whatever the system language; it now follows the Windows display
  language — Simplified Chinese, or English for everything else — with no
  language prompt, and also when installing over an earlier version, whose
  English it used to keep.

## v2.1.9 — A session of its own (2026-09-11)

### Every session keeps its own background tasks

- **Background tasks belong to the session that started them.** They were
  global: every session saw every job, one session's agent was told when
  another's finished, switching workspaces killed them all, and nothing of
  them survived a restart. The tasks panel and the agent now see only the
  current session's jobs; another session's keep running, in their own
  workspace, until that session stops them or is deleted, or the app quits.

- **A session remembers its tasks.** What each one ran, how it ended, how
  long it ran and what it printed stays with the session and is still there
  the next time it opens, until it is cleared. A task still running when the
  app quit reads as stopped, not as finished.

- **A session belongs to its workspace.** Opening one moves to its folder —
  and says so when the folder is gone, instead of failing in silence and
  leaving the header showing one workspace while the agent worked in
  another. Choosing a folder while a session already holds a conversation
  starts a new session there rather than moving the old one.

- **The session rail can be grouped by workspace**, under Settings → Code.

### Background tasks you can see into

- **The background pill opens a panel.** It used to offer one thing: kill
  them all. It now lists running tasks, then finished ones, each with its
  status — running, completed, stopped, or failed with its exit code — and
  its running time; opened, a task shows its full command and its output,
  live while it runs. Tasks can be stopped one at a time or together, and
  finished ones cleared.

### What a turn changed, at the end of it

- **A turn that edits files ends with a card of what it changed.** Each file
  with its net lines added and removed, its diff one click away, and an undo
  for that file or for all of them, after a confirmation — back to how it was
  before the turn, or removed if the turn created it. The card appears after
  a turn you stopped too, and undo still works after a restart, from the
  copy the card kept. A turn that changed more than five files starts with
  the card folded to its totals.

### A window that opens the right size

- **The window opens scaled to the screen,** at the proportions other
  desktop apps open at, centred, and without appearing at one size and
  jumping to another. It opened at a fixed 1040×720 — half of a 1080p
  screen.

- **Closing from fullscreen on macOS works every time.** The window leaves
  fullscreen with the system's own animation, then goes to the tray, and
  comes back as a normal window. It used to hide the whole app instead,
  which macOS refuses while the fullscreen menu bar is showing — and the red
  X is in that menu bar — so it waited, and after a minute gave up with the
  window still up.

### From the v2.1.8 rebuild

These reached v2.1.8 as a rebuild after it went out; they are listed here for
anyone who installed v2.1.8 on release day.

- **On macOS the menu-bar icon is a glyph,** drawn the way the system draws
  its own and tinted to match a light or dark bar, instead of the
  full-colour app icon.

- **Long coding sessions stop re-reading themselves.** The session title no
  longer wipes the cache between the first turn and the second; on MLX a
  long run no longer re-reads everything at every step after about forty;
  something the agent remembers no longer changes the start of the next
  turn's prompt; past 40% of the window the history is no longer summarised
  again at every turn; a turn too large for the window no longer ends the
  session; and a model stuck resending one broken tool call is stopped after
  four.

## v2.1.8 — An import that finishes (2026-09-10)

### A book that closed the app now imports

- **Dense text no longer takes the embedder down with it.** A 348-page book
  in Chinese closed the app every time it was imported, and left nothing in
  the log. The note the previous release taught indexing to leave named the
  moment: the first batch of pieces. The embedding model reads each piece in a
  single pass — llama.cpp cannot split one for it — and that pass was sized at
  512 tokens while pieces were cut at 1020. English runs near 200 tokens a
  piece and never came close; 800 characters of Chinese runs near 650, and 283
  of that book's 377 pieces were over the line. Past it llama.cpp does not
  return an error, it aborts the process. The pass now holds a whole piece, and
  a piece is cut to whatever the pass actually got rather than to what it was
  assumed to get.

- **The embedder stops asking a full card for everything it has.** Found on
  the way to the crash above, and not its cause: it was loaded asking for
  every layer on the GPU, with no look at what was free and a chat model
  already on the same card. The chat model has always been sized against free
  memory, because a graphics driver answers an over-ask by ending the process
  rather than returning an error. The embedder now uses the same rule, from the
  same code.

- **Indexing runs on the GPU on a Mac too, 4.5× faster.** It had been held on
  the CPU since a Metal load was seen to leave its memory wired after the model
  was unloaded. It now loads the way the chat model does — through malloc, with
  Metal's residency sets off — and is sized by the same rule, against what Metal
  and the machine both still have free. Measured on the book above before it
  moved: 377 pieces in 36 s against 164 s on the CPU, no memory left wired after
  unloading, and vectors that agree with the CPU's to a cosine of 0.997 at worst
  — so what a question finds does not change, only how long importing takes.

### The agent can press a key

- **`browser_key`.** The browser tools could click and fill a field, and there
  was no way to press a key: nothing submitted a form that wants Enter, nothing
  dismissed a dialog with Escape, no Tab between fields, no arrows through a
  list, no shortcuts. Typing into a field sends no keystroke at all — it is the
  right way to fill a form and no way to do anything a key means. The new tool
  sends real key events, optionally focusing a field first, and refuses a key
  it does not know rather than sending something else.

### A menu-bar icon that looks like one

- **On macOS the menu-bar icon is a glyph, not the app icon.** It was the
  full-colour navy square from the Dock, sitting in a row of monochrome glyphs.
  It is now drawn the way macOS draws menu-bar items: the app icon's own bubble
  and graph in black on transparency, tinted by the system to match a light or
  dark bar. Windows and Linux keep the colour icon their trays expect.

### Long coding sessions stop re-reading themselves

A local model picks a conversation up from where its cache left off, and on
the Qwen3.5 family a single token out of place means reading the whole
conversation again. Code mode had several ways of putting one there.

- **The second turn of a session no longer starts from nothing.** The session
  title was asked for after the first turn, as a prompt of its own, and the
  engine keeps one cache: the title replaced everything the first turn had
  built, and the second turn read all of it again. It is now asked for before
  the first turn, when there is nothing yet to lose. The second turn's first
  round went from none of its prompt resumed to 97–99%, on both engines.

- **A long run on MLX stops re-reading itself at every step.** The engine
  replays each turn as the model actually wrote it, because re-encoding a turn
  from its text does not give back the same tokens. It kept those records for
  about forty turns; past that, each new step pushed out a turn the
  conversation still carried, and the whole prompt was read again — step after
  step, with no compaction anywhere near. A record now lasts as long as its
  turn: 61 steps of the same run, none of them re-read.

- **Remembering something no longer costs the next turn.** Project memory sits
  at the front of the prompt, and the agent is asked to remember what it found
  as it finishes. Memory was re-read for every turn, so each thing remembered
  changed the front of the next turn's prompt. A session now keeps the memory
  it started with; what it remembered along the way is already in front of it.

- **Earlier turns are no longer trimmed at the start of every turn.** Past 40%
  of the window, a session's history was summarised at the start of every
  turn, because one turn of work was enough to cross the line again. History
  now goes in as it was and is condensed only when the window is actually full.

- **A prompt too long for the window no longer ends the session.** A 4B model
  wrote a 16,000-token file in a tool call whose JSON never closed; kept as it
  was written, it filled the window on its own, the step failed, and every turn
  after it failed the same way. The engine's own count of the prompt now drives
  compaction and the step runs again, and a turn too large for anything else is
  cut down to its beginning and end.

- **The same broken tool call no longer repeats for a whole turn.** A model
  that sends an unparseable call again gets a pointed hint — an unescaped
  quote is the usual cause — and a hotter sample, and the turn pauses after
  four. One 4B model had sent the same call twenty times in a row.

- On llama.cpp, a reply that re-encodes to different tokens than the model
  generated is kept as generated instead of being read again.

### From the v2.1.7 rebuild

These reached v2.1.7 as a rebuild after it went out; they are listed here for
anyone who installed v2.1.7 on release day.

- **An import that takes the app down leaves a trace.** Some failures do not
  unwind, and on Windows the system leaves no crash report either, so the log
  was empty. Indexing writes down what it is about to do before doing it, and a
  note that outlives the process is reported at the next start with the file,
  its size and the phase it stopped in — which is how the crash above was found.

- **A document that did not finish indexing is no longer listed as though it
  had**; one already left behind is cleared when the knowledge base opens.

- **A scanned document is read from its pictures** instead of being refused,
  and **describing a document's figures can be switched off** under the
  citations slider in Settings → Chat.

- **Models can live somewhere other than the system drive.** Settings → Model
  takes a folder; the chosen folder replaces the default locations rather than
  joining them, nothing is moved or deleted, and restoring the default lists
  the old locations again.

## v2.1.7 — A long run that stops starting over (2026-09-06)

### A long run stops starting over

A prompt is resumed from the engine's cache up to the first token that differs
from last time. On the architectures the Qwen3.5 family uses, a difference is
not a partial resume: three quarters of their layers keep a recurrent state
that cannot be rewound to a midpoint, so anything the cache cannot account for
throws all of it away and the conversation is read from the beginning. Six
things in code mode were doing exactly that, and one audit found each of them —
the production loop driven for real, every prompt on its way to the engine
measured against the one before it.

- **The clock was in the system prompt, to the minute.** The system prompt is
  the first thing in every prompt, so a turn that began in a new minute matched
  the cache for about twenty tokens and re-read everything after them. It rides
  on the turn's own message now, where it grounds "today" and "now" exactly as
  before and changes nothing that came before it.

- **The answer that ended a turn was never written down.** The engine held
  those tokens; the next turn's prompt did not contain them, so the cache had
  to be trimmed and could not be. Measured at 0% of the prompt resumed on every
  continuation, against 89–99% within a turn. The model could not see what it
  had last told you, either.

- **Tool results arrived as if you had typed them.** The probe that decides how
  to store a turn asked only "does this still append?" and took the first shape
  that did — starting from tool results as plain user text, which appends
  perfectly well. A Qwen3.5 template reads a tool result only in the tool role:
  it scans back for the last thing the user actually asked, skipping tool
  turns, and a result arriving as user text is counted as a new request. The
  model would then announce that you had sent one, halfway through the work it
  was already doing, and repeat your request back at you. The probe prefers the
  most faithful shape that appends now, and checks the result survives into the
  rendered prompt at all — a template with no branch for a role can drop the
  message instead of failing, which appends beautifully and hands the model
  nothing.

- **The closing tag of a tool call went missing.** Generation stops at
  `</tool_call>`, and the stop text is trimmed from what the app receives — but
  the model wrote those tokens and the engine cached them. One round matched
  5006 of 5010 cached tokens and threw all 5006 away over the four it could not
  account for.

- **Two paths recorded a turn their own way**, so a template that reads
  reasoning from a field of its own saw an empty thought followed by content
  that still had the reasoning inside it. Every path records a turn through one
  door now.

- **A repeated call cost the conversation twice over.** Turning reasoning off
  for a single step re-renders the whole history — the engine puts an empty
  thought in front of every past turn when reasoning is off — so the prompt
  stopped matching, the conversation was read again, and the step after it
  flipped back and read it again. The breakers that fire on a repeated call
  keep the hotter sampling, which is what actually changes the next answer, and
  leave the flag alone; a repeated call is usually progress here, re-running
  the tests after an edit being the obvious case.

Measured after, on the same long task through the same loop: a median of 99% of
each prompt resumed from cache on both engines, across turn boundaries as well
as within a turn. What still costs a full read is a first turn, a conversation
crossing the point where its history has to be compacted, and the first turn
after the app restarts — the cache lives in memory and does not outlive the
process. The turn after that one resumes 99% again.

### Speculative decoding, on models that bring their own head

- **A model that ships a prediction head can use it.** Some checkpoints carry a
  small extra block trained to guess the tokens the model is about to produce;
  the model then checks a whole run of guesses in one pass instead of one pass
  per token. Both engines can drive it now, and every token that survives is
  one the model's own sampler drew — the reply is the reply it would have given
  either way.

- **It ships off, and marked experimental.** Measured, it is a large win on
  text whose continuation is obvious and roughly a wash on ordinary prose, and
  nothing readable before a reply starts says which one it will be. A default
  that is sometimes slower is not a default. The switch is in Settings → Model,
  offered only on models that actually carry a head — read from the file rather
  than assumed, and greyed out with a reason on everything else.

- **How far ahead to guess is measured, not assumed.** The depth the
  checkpoints suggest was the slowest setting on the hardware this was measured
  on: deeper means wrong more often, and a wrong guess is paid for twice on a
  model whose layers cannot be rewound. Chat and code mode share one engine and
  therefore one answer; forgetting to pass the setting down a loading path is a
  compile error now rather than something to notice later.

### A document that fails to import says so

- **An import that takes the app down now leaves a trace.** Some failures do
  not unwind — an allocation that fails inside a native library, a driver that
  aborts — so no error is ever raised and, on Windows, the operating system
  leaves no crash report either: the window closes and the log is empty.
  Indexing now writes down what it is about to do before it does it, and a
  note that outlives the process is reported at the next start with the file,
  its size, and the phase it stopped in.

- **A document that did not finish indexing is no longer listed as though it
  had.** Its record went in carrying the full count of pieces before a single
  one had been stored, so an interrupted import left a document that looked
  ready, could be ticked, and contributed nothing to an answer. The record is
  only completed once every piece is in, a failure takes it back out, and one
  already left behind is cleared when the knowledge base opens.

- **A scanned document is read from its pictures.** Importing a PDF, Word or
  PowerPoint file has the vision model describe the figures inside it, and for
  a document with no text layer those descriptions are the only reading of it
  there is — yet extraction failed first and threw them away, reporting a scan.
  Text and descriptions are now taken from whichever succeeded, and only a file
  that yields neither is refused. A document carried by its pictures alone says
  so at the top, so the model knows what it is reading.

- **Describing those figures can be switched off**, under the citations slider
  in Settings → Chat. It runs the vision model once per image on top of the
  model already loaded, which is the least predictable memory cost of an
  import; on by default, since that is what indexing has always done.

### Models can live somewhere other than the system drive

- **Settings → Model takes a folder.** Weights are the largest thing this app
  puts on a disk by two orders of magnitude, and both default locations sit on
  the system drive — which on Windows meant C:, or nowhere. The folder is
  checked by writing a file to it before it is accepted, because the failure it
  prevents is silent and distant: a setting that looks saved and then breaks
  every download after it.

- **The chosen folder is the folder.** It replaces the default locations rather
  than joining them, so the picker shows what is actually there; nothing is
  moved or deleted, restoring the default lists the old locations again, and
  the models that stop being listed are counted and named at the moment of the
  change. "Open models folder" opens the chosen one whether or not anything is
  in it yet — which is exactly when it most needs opening.

### From the v2.1.6 rebuild

These reached v2.1.6 as a rebuild a day after it went out; they are listed here
for anyone who installed v2.1.6 on release day.

- **A generation is no longer bound to the page that asked for it.** The
  interface can be replaced under a running turn — the webview reloads and
  takes the JS context with it — and the reply went with it. The app holds the
  turn now: nobody listening is not a reason to stop, the text is written to
  the conversation when the turn ends however it ends, and a page that comes up
  asks whether one is in flight — if it is, the conversation opens on its own,
  everything generated before that page arrived is already there, and the rest
  streams in as it is produced. A reload also replayed the request that was in
  flight, so one reply started a second generation that took the slot while the
  real one carried on unseen.

- **The composer stops losing a line to a scrollbar** at 110% and 120% UI
  scale, where a fractional device pixel ratio left the text a pixel wider than
  its box and the horizontal scrollbar that appeared for it ate fifteen pixels
  of height. It grows to fit a wrapped line now instead of scrolling it.

- **The error log can be emptied** from Settings, next to the button that opens
  it, with the confirmation any destructive action gets.

## v2.1.6 — A click that lands, and a session that stops dying quietly (2026-09-03)

### A reply that outlives its window

- **A generation is no longer bound to the page that asked for it.** The
  interface can be replaced under a running turn — the webview reloads and
  takes the JS context with it — and three separate things made that fatal.
  The llama.cpp sink returned the failure from sending to a listener that had
  gone away, so the first token after the page disappeared ended the turn. The
  reply existed nowhere else, since tokens accumulated in that page's memory
  and reached the conversation only when the turn finished. And there was no
  way back into a turn already running. Now the app holds the turn: nobody
  listening is not a reason to stop, the text is written to the conversation
  when the turn ends however it ends, and a page that comes up asks whether one
  is in flight — if it is, the conversation opens on its own, everything
  generated before that page arrived is already there, and the rest streams in
  as it is produced.

- **One reply, one generation.** A reload replays the request that was in
  flight, so the interface issued a single call and the command ran twice for
  the same message. Two generations then ran at once on one model, and the
  second — with nothing in it yet — took the slot, so the page that came back
  attached to the empty one and watched a reply start over from the beginning
  while the real one carried on unseen.

- **The log says what a reload actually costs.** It claimed everything in
  flight died with the page. A chat reply no longer does; a code-mode run,
  which lives in the page, still does.

### Around the interface

- **The composer stops losing a line to a scrollbar.** At a UI scale that lands
  on a fractional device pixel ratio — 110% and 120% — sub-pixel rounding left
  the text about a pixel wider than its box, and the horizontal scrollbar that
  appeared for it ate fifteen pixels of HEIGHT. Measured in the app: at 100%
  the content box is the full 39px, at 110% it is 24px, which is the placeholder
  clipped under a grey bar. A textarea wraps, so there was never anything to
  scroll sideways. The composer also follows its content now, growing to fit a
  wrapped line instead of scrolling it.

- **The error log can be emptied** from Settings, next to the button that opens
  it — with the same confirmation any destructive action gets. Once a report has
  been sent, everything before it is noise in front of the next real entry.

### The agent's browser

- **A click reports success only if the element it named got it.** A control
  still settling — a popover animating in, a scroll container snapping back, a
  banner sitting on top — is somewhere else by the time the event is sent, and
  the event lands on whatever now occupies that spot. Reported as a success,
  that is the failure an agent cannot escape: it is told the click worked, so
  it has no reason to try anything else, and it clicks the same button until
  the turn dies. The target is now armed before the click and asked afterwards
  whether it fired; a miss names what is in the way, and a coordinate the hit
  test rejects is never clicked at all.

- **A choice can be clicked by the words that are on screen.** An answer in a
  list wears a badge the page adds — `1`, `2)`, `3.` — so the element carries
  "2 jolie" while the page reads "jolie". Asking for what you can read matched
  neither exactly nor by prefix and fell through to a substring match, where
  the panel wrapping every choice matched too, and won. The click landed on the
  panel, well away from any option, and nothing was selected. Two rules, both
  general: among elements that match, prefer the one carrying the least text
  beyond what was asked for — anything wrapping a control always carries more —
  and compare with a leading list badge removed from both sides.

- **The element list says what state a control is in.** A greyed-out submit
  read exactly like a live one, and an answer already chosen like an untouched
  one, so a model clicked a dead button over and over and lost track of what it
  had picked. Disabled, selected and expanded are now surfaced, and clicking a
  disabled control says so instead of quietly doing nothing.

- **One `browser_close` no longer ends browsing for the rest of the run.** The
  closed browser's actor cleared the cached handle as it exited — by which time
  the next browser had already been launched and cached, so it wiped its
  successor's. Every later call then built a window of its own, ran one command
  in it and lost it: navigation reported success while every read came back
  blank, because the read happened in a window that had never been navigated
  anywhere. Handles are tagged, and an actor forgets only its own.

- **A browser left open from a previous run is taken back.** Force-quit the app,
  or reload it in development, and its browser window stays up holding the
  profile. Chrome will not start a second browser on one profile — the new
  process hands its command line to the one already running and exits — so the
  launcher waited out its deadline for a debugging port that was never coming,
  and every browser tool answered "Chrome did not become ready in time" until
  the user found the stray window themselves. The endpoint recorded in the
  profile is tried first, and that browser is driven when it answers. When the
  record is gone — Chrome removes it on a clean exit, and an older build of this
  app removed it too — the process list still knows who holds the directory: it
  is asked to quit, and the launch runs again.

- **A dead browser thread no longer takes the tool with it.** A sender whose
  thread has gone is not detectably dead; it only fails when something is sent.
  So a thread that ended left its handle cached and every later call failed on
  the send. The thread now drops the handle on its way out, whichever way it
  leaves.

- **The controls a quiz is actually built from are reachable.** A choice is a
  `[role=radio]`, and the element list collected only `button`, `link`,
  `menuitem` and `tab` — the three answers to a question were not in it. The
  standard interactive roles are all collected now, along with anything a site
  made focusable and clickable without saying so. The list was also capped
  silently, so a long page spent its whole allowance on the header; what is on
  screen comes first now, and a truncated list says it was truncated. Typing
  goes in the way a browser types, so a React input registers the text instead
  of reporting itself empty while the page's own button stays grey.

- **A screenshot of a very long page stops taking the model down with it.** A
  game map or an endless feed is tens of thousands of pixels tall: decoding one
  costs hundreds of megabytes before a single tile exists, and it splits into
  more pictures than any model can be shown. The capture is bounded to a window
  around wherever the page is now.

- **Interaction got about eight times faster.** Every drain of the browser's
  event queue blocked on a read timeout that was empty nearly every time, and
  the settle loop paid it on every poll. Draining what has arrived instead,
  leaving as soon as the page goes quiet, and gathering the digest in one round
  trip instead of three: on a real site a click went from 4.1s to 0.47s, a page
  read from 130ms to 8ms, a scroll from 700ms to 260ms.

- **Repeating a click is judged by whether the page moved.** Pressing Continue
  through a story, or Next through a wizard, is not spinning while every press
  advances the page — but it was cut off at five. Meanwhile alternating between
  two dead controls never repeats a single call, so it ran unchecked to the
  step limit: one live run spent eighty steps rotating three clicks on a page
  that never changed. Identical calls are now fine while the page keeps
  changing, and a rotation that keeps landing back on the same one or two
  states is stopped.

### Speech that stops coming back

- **Speech that stopped no longer stays stopped until the app is restarted.**
  The output context was replaced only when it reported `closed`. WebKit has
  another state — `interrupted`, reached by an audio route change, the machine
  sleeping, another app taking the device — and `resume()` on one of those can
  reject, or simply never settle. Neither was handled, so the same dead context
  was reused for every later utterance. A resume now has a deadline; missing it
  marks the context unusable and the next utterance starts on a fresh one.

- **One bad synthesis no longer ends voice for the session.** The speech
  engines live behind locks for the life of the process, and a panic inside any
  one call poisons the lock it was holding — so every later call failed on the
  poisoning alone, with the model perfectly fine. What these locks guard is a
  loaded model rather than a half-written structure, so the guard is taken back
  and used, and the recovery is written to the error log.

- **Spoken replies are stitched on the audio clock.** Each clip was built and
  started only after the previous one's end had made its way back to the main
  thread — which, during a spoken reply, is streaming tokens, rendering, and
  driving IPC. A whole event loop landed at every sentence boundary, exactly
  where it is most audible. Clips are now scheduled against the context clock,
  so the audio thread runs them together whatever the main thread is doing.

- **English dictation stops coming back as one word repeated.** The tail
  padding handed to Whisper sat inside a band that makes the English model
  degenerate: "hello world, this is a voice test" transcribed as "Hello" twelve
  times. Swept against the model rather than reasoned about — 0 is clean, 100
  through 300 are broken, 400 and up are clean again — and the padding now sits
  well clear of the band.

### A long-running app

- **One panic no longer ends persistence for the session.** The conversation
  database sits behind a lock for the life of the app, and a panic anywhere
  inside a query poisoned it; every command after that failed on the poisoning
  alone, so the app quietly stopped reading and writing conversations. SQLite
  finalizes a statement when it drops, so what comes back is a usable
  connection.

- **Finished background jobs stop accumulating.** Only running jobs were
  counted against a limit, so a session that backgrounded a hundred commands
  kept a hundred entries, each with its buffer, for as long as the app was
  open. Results stay readable far longer than anything reads them back, but the
  oldest now give way; a job still running, or one whose result nobody has
  collected, is never touched.

### The thinking ladder

- **The menu ticks the rung the model will actually use.** The chosen rung is
  remembered per app while ladders differ in length, so a rung picked on a
  four-rung model can be absent from the three-rung one you switch to. The menu
  then ticked nothing while the engine, handed no rung at all, let the template
  fall back to its own default — what was displayed and what the model was
  asked for had come apart. The rung is resolved against the ladder in front of
  it, and clamping is by position, so the third rung of four becomes the third
  of three rather than the bottom one.

- **Code mode lights the depth you chose.** Drawing each model's own rungs made
  every tab read a rung, and a model without a ladder has none — so Normal and
  Deep stopped highlighting at all. (Shipped in a v2.1.5 rebuild; listed here
  for anyone who installed v2.1.5 on release day.)

- **A multimodal MLX model arrives with its processor configuration.** The
  downloader named the files it would take one by one, and that list never had
  `processor_config.json` in it. The sidecar can synthesize a replacement for
  the few families it has a recipe for, which is what made this look
  intermittent rather than constant: vision worked on Qwen and Gemma and went
  quietly missing on everything else. Every top-level `.json` now comes down.
  (Also from that v2.1.5 rebuild.)

### Elsewhere

- **Six load failures now speak the reader's language.** Every user-facing
  message in the engine is bilingual — 179 of them in one file — except six,
  which a Chinese interface reported in English. One is the out-of-memory
  refusal, among the likeliest failures anyone meets. Found by running the
  failures rather than reading the code.

- **Bilibili links work again, and a refusal reads like one.** Chaty asked
  Bilibili's API with a Safari user agent; a browser string without the cookies
  a browser carries is the fingerprint they screen for, and the same endpoint
  in the same second returned 412 six times out of six for it and 200 every
  time for a plainly identified client. Chaty now says who it is.

- **Protocol stops flashing at the head of a reply.** A model that addresses
  each span to a recipient sends that recipient before the tag that terminates
  it, and the hold for half-arrived markers only looked behind the last `<` —
  so ` to=self` was rendered as answer text at the head of every turn until the
  tag landed.

## v2.1.5 — Muse-Glimmer, on both engines (2026-08-30)

### Muse-Glimmer, end to end

- **Both engines run it.** Neither knew the architecture: llama.cpp had no
  `muse-glimmer` at all and refused every GGUF outright, and MLX answered
  `unsupportedModelType`. Both now run it — chat, code, vision, and its four
  native reasoning rungs — and agree on what they produce.

- **Two departures that are invisible in the checkpoint.** The attention scale
  is `qk_scale_factor / head_dim` — the folded form of scaling the QK-normalised
  queries and then letting attention scale again. The same key names a different
  quantity in the two configurations this model ships under, and reading one
  convention's constant through the other's formula leaves the attention 11×
  too sharp, which is noise rather than text. The token embeddings also pass
  through a parameter-free RMS norm, which leaves no weight behind to notice is
  missing.

- **Both weight layouts load.** A packaged MLX artifact fuses the attention gate
  into the queries and has its norms folded; a multimodal export keeps them
  apart, names the four norms positionally, and stores them as offsets from 1.0.
  The renames are positional and must not cascade — the export's
  `post_attention_layernorm` is the norm after attention, while that same name
  belongs to the one before the MLP in the packaged form.

- **It reads images.** A 50-layer vision tower that attends inside 32×32-patch
  windows except on every fourth layer, with a learned position table resampled
  to whatever grid the image actually has. Each image expands to
  `<|image_start|>`, one token per merged patch, then `<|image_end|>` — without
  those markers two images share one unbroken run of placeholders and the cache
  cannot tell where the first one ends. With them, a follow-up question after
  two images reuses 68% of the window, the same as the GGUF engine.

- **ATEM is read as reasoning and answer.** This model addresses each span to a
  recipient instead of tagging it, so a whole turn's deliberation used to arrive
  as answer text. Reasoning now travels in a field of its own, which is where
  the model's template looks for it.

### A model's own thinking ladder

- **The rungs are the model's, however many there are.** Chat listed 高 twice
  on a four-rung model, because anything that was not low or medium took the
  same label; `high` and `xhigh` now have names of their own. Code had the
  ladder written into the component — four fixed tabs mapped to three rungs —
  so a four-rung model lost one outright. The tabs now come from the model, and
  `Off` stays Chaty's, because a ladder has no rung for not thinking at all.

### Under it

- **llama.cpp moved forward** to a build that carries the architecture. Every
  local GGUF was re-checked on it: ten models, unchanged answers, prefix reuse
  from 75% to 93%.

- **A model llama.cpp refuses now says why** — whether the file is not a GGUF at
  all, or the build does not know its architecture, or the converter wrote the
  model's name where the architecture belongs. It also says why an embedded chat
  template was rejected instead of silently falling back to ChatML, which is
  what let a model speak the wrong protocol while looking like it worked.

- **A multimodal MLX model arrives with its processor configuration.** The
  downloader named the files it would take one by one, and that list never had
  `processor_config.json` in it. The sidecar can synthesize a replacement for
  the few families it has a recipe for, which is what made this look
  intermittent rather than constant: vision worked on Qwen and Gemma, and went
  quietly missing on everything else. Every top-level `.json` now comes down —
  a model folder's top-level JSON is configuration, and all of it is something
  a loader may ask for.

- **The renderer no longer reports a restart that did not happen.** A page
  replaced within the first seconds of a window's life is the window opening,
  not a crash.

- **Brazilian Portuguese** covers the interface, including the strings that
  carry placeholders. Thanks to the community contributors on those PRs.

## v2.1.4 — Chinese speech, and a picture that stops costing the conversation (2026-08-28)

### Chinese speech, in and out

- **Chaty listens and answers in Chinese.** Speech recognition was English-only
  and text-to-speech had no Chinese voice at all, so the whole voice section
  was hidden outside the English UI. Recognition now runs multilingual Whisper
  when Chinese is in play, and a Chinese reply is spoken by a local VITS voice
  while English keeps Kokoro. Which one speaks is decided per utterance.

- **Each voice is picked from its own list.** The two are separate models with
  separate speakers, so Settings → Voice offers an English voice and a Chinese
  one, and neither moves when you change the other. The preview plays a sample
  per voice rather than only the language the interface happens to be in. The
  switch is on by default in the Chinese interface and can be turned off
  there, and a reply in either language has the read-aloud button that used to
  exist only in English.

- **English speech did not get worse to make room for it.** Multilingual
  Whisper is a real accuracy drop on English, so English stays on `base.en` —
  the model already on disk, no re-download, no orphaned directory. The
  multilingual model is fetched only when Chinese is actually in play: the UI
  is Chinese, or the "Chinese voice support" switch is on. Its files are
  pinned to a revision rather than to a moving branch, so a size check can no
  longer pass on bytes that changed underneath it.

- **A half-downloaded voice model repairs itself.** Files land in a staging
  directory and are moved into place atomically, each model reports whether
  every runtime file it needs is present and plausibly sized, and an
  installation left incomplete by an interrupted download is completed one
  file at a time instead of fetched again from the start.

- **The voice preview plays, and says so when it cannot.** WKWebView applies
  Safari's user-activation rules: an `AudioContext` created after the
  synthesis round-trip starts suspended, because the click that began it is no
  longer current. One output context is now unlocked on the first gesture,
  before synthesis. A preview or transcription that fails shows its reason
  instead of failing silently.

- **Live Mode stops racing the microphone.** Starting a new capture before the
  previous one had released CoreAudio failed to open the device. The capture
  thread now signals when the device is actually released and the next start
  waits for that signal (with a timeout for a wedged audio backend), without
  holding the stop lock while it waits. Two genuinely concurrent starts still
  get an error rather than one silently taking the other over.

### Pictures stop costing the conversation

- **A picture stopped throwing the conversation away.** Through MLX, any prompt
  carrying an image was evaluated from the very beginning — the whole
  transcript, every turn, on the screenshot round and on every round after it.
  Measured across seven local models in both thinking modes: 0% of the window
  reused from the moment a screenshot entered a conversation until the end of
  it. Two causes, both fixed. The chat template rewrites a stored turn's
  reasoning when pixels force it to render the history, and re-encoding a
  turn's text is not the inverse of generating it — on Qwen3.5 2B the word
  "Chaty" comes back as a different pair of tokens than the model emitted, and
  one pair is enough to end the match. Chaty now replays the exact tokens each
  turn occupies in the cache. Same sweep afterwards: 99-100% on every round
  after a picture, all fourteen combinations.

- **A second screenshot resumes the conversation instead of re-reading it.**
  The round that brings a NEW picture used to start over: everything under it
  was re-evaluated because a call carrying pixels was assumed to be positionable
  only from the beginning. It is not — the model takes its positions from the
  cache — so only the new picture is read now, and the conversation beneath it
  is kept. On a screenshot round the reuse is larger than the entire previous
  prompt. The older screenshot also stays visible instead of being dropped to
  save an encode that no longer happens; a model that accepts one image per
  prompt still swaps.

- **A screenshot in a long conversation stopped taking minutes.** The span a
  vision model reads in one pass ran from the start of the prompt to the last
  picture in it, so a screenshot's cost was set by the transcript underneath —
  7.9k tokens took 147 seconds on a 35B, 12.3k took 187, and the owner's real
  50k round had produced nothing after ninety minutes with 20 GB of swap
  churning. The text below a picture is ordinary text and now goes in chunks
  like any other; only the picture's own span is one pass. A 48k-token
  conversation with a four-tile screenshot reads in 13 seconds against a warm
  cache and 131 cold.

- **A full-page screenshot previews as the full page.** The capture is split
  into segments before it reaches the model, because a picture is read in one
  forward pass and a tall page as a single image is an allocation no engine
  wants — but the step card was given the first of those segments, which is the
  top of the page and reads exactly like a viewport snapshot. One capture in
  the owner's session became twelve segments, of which the card showed one.
  The whole page is now kept alongside the segments: the card previews and
  downloads the page, the model still gets the pieces.

### A turn that stops saying anything

- **A turn that stops saying anything is now cut.** Not a runaway thought — the
  think budget is the only ceiling on how much a model may reason, and that
  stays. This is the other failure: output carrying no information at all. A
  Qwen3.6 35B step ran to 31,416 tokens of "!" at 1.1 tokens a second after a
  screenshot, twenty minutes of it, and nothing stopped it because the only
  ceiling was the token cap. Four hundred characters of one repeated character
  (or a two-to-four character cycle twice as long) now ends the step, the
  wreckage is kept out of the transcript rather than handed back as a pattern
  to continue, and the step is retried once. Twice in a row pauses instead: at
  that point it is the model or the file, not sampling.

- **The files the model wrote stop crowding out everything else.** A
  `write_file` call carries the whole body in its arguments, and compaction
  reached tool RESULTS and reasoning but never a tool CALL — in the owner's
  session four such turns were 92,001 of the transcript's 111,781 characters.
  When the window tightens, the bodies of all but the two newest are replaced
  by a line naming the file and its size. The call itself stays, so the turn
  still reads as the turn it was, and the file is on disk if the model wants it
  back.

### Documents that cannot be read say why

- **A PDF that the text extractor cannot read no longer kills the read.** The
  extractor asserts, rather than errors, on font encodings it has not
  implemented — the CMap most Chinese-authored PDFs use is one of them, and
  both of the owner's own textbooks brought it down with `assertion failed:
  name == "Identity-H"`. Nothing about that is a fault worth a crash: the whole
  document is still tried first, and where it gives out the pages are read one
  at a time, keeping every page that parses and saying how many it could not.
  One of those textbooks went from nothing at all to 38,295 characters, with 39
  of its pages noted as skipped. The same guard covers attachments, the browser
  download path, and knowledge-base indexing, where one bad file used to be
  able to end the whole run.

- **A PDF with no text in it says so.** A scan is pages of pictures with no
  text layer underneath, and it used to come back as an empty document with no
  explanation — 199 of the 200 pages in the owner's grammar manual are exactly
  that. It now says what it is.

## v2.1.3 — A long conversation stops starting over (2026-08-27)

### The conversation the engine can still recognise

- **Chat mode stopped re-writing its own summary every turn.** Once a
  conversation passed the compaction threshold, the older turns were condensed
  again on every single message — a fresh wording each time, sitting in the
  system message, which is the opening of the prompt. Everything behind it
  moved, so the engine could match nothing it had already computed: measured on
  Gemma-4 26B through MLX, 99% of the window reused on the turns before
  compaction began and **0% on every turn after it**, plus a whole extra
  generation per turn to write the summary again. The summary is now kept until
  the conversation outgrows the room it left, and when a new one is due it is
  written from the previous summary rather than from an increasingly elided
  transcript. Same measurement afterwards: 99-100% on the turns in between.

- **Reasoning kept in its own field counts against the window again.** Some
  templates read a turn's thinking from `reasoning_content` rather than from
  the message body, so Chaty splits it out for them — and the token budget
  counted only the body, reading a whole reasoning history as very nearly free.
  Qwen3.8 27B is the one local model that splits it, and it was the one model
  in a fourteen-model sweep that walked off the end of its own window: six
  turns in a row answered with "context" and generated nothing, while the
  budget still reported room to spare. The same shape as pictures counting for
  nothing before 2.1.2. What the engine charged for the last prompt is now also
  a hard stop on how far a standing summary may let the transcript grow —
  ground truth outranks the estimate.

- **Per-turn material moved out of the system message.** Today's date and the
  web-search results were merged into the one leading system block. A regex on
  *this* question decides whether the date line is there, and the results are
  new every turn — so a single question containing the word "recent" cost two
  full re-prefills, the turn that added the line and the turn that dropped it
  again: 2% and 1% reused against 81% and 94% around them. They belong to the
  turn that produced them and now travel with it, which also means the answer
  that cited a source keeps the source instead of standing alone afterwards.

- **Code mode's cross-turn trim leaves room to grow.** It freed exactly enough
  to slip back under its 40% ceiling, so the next turn was over again — the
  ceiling-hugging that mid-turn compaction had already been fixed for, on the
  other side of the turn boundary. It now trims well under, and the turns in
  between are prompts the engine still recognises.

### Turns that tell you what happened

- **Thinking and web search can no longer both claim to be on.** They are
  mutually exclusive — a searching turn is sent with reasoning suppressed — and
  every switch was expected to remember the other. The command palette's did
  not, so turning search on from ⌘K left a tick beside Thinking in the Tools
  menu while every later turn quietly stopped reasoning. That is the "some turns
  just don't think" report: nothing to do with the model.

- **A turn with no answer in it says so.** Two ways it happened, both silent.
  The prompt outgrew the window, so nothing was generated at all and the message
  was never even saved — the turn vanished on reload. Or the model reasoned to
  the end of its budget, or to EOS, and stopped without writing an answer,
  leaving a bubble holding only a thought. All three now say which one it was,
  and what to do about it.

- **A GPU load that was quietly cut back now says so.** After a driver crash the
  next load takes fewer layers and halves again if that crashes too, clearing on
  the first load that survives. Only the bottom of that ladder — CPU-only — was
  ever reported; the rungs in between loaded in silence, and the model just ran
  slower for no stated reason.

### The knowledge base, and two limits that were not ours to set

- **The knowledge base answered out of six chunks.** The count was written into
  the search itself with a ceiling of twelve above it, so a library of two
  hundred documents cited six of them however much of it was relevant, and
  nothing in the app could raise that. It is a setting now — chat and the
  `search_docs` tool both read it — and the clamp only stops a runaway value
  reading the whole table into one prompt.

- **Indexing a large file could take the app down.** The chunker collected an
  oversized paragraph into memory four bytes a character first, and a file with
  no blank line in it — minified JavaScript, one-line JSON, a log — IS one
  paragraph. It walks the text one chunk at a time now, and refuses something
  past a bound with a message naming the size rather than dying in the middle
  of it.

- **The step and timeout ceilings can be switched off.** The slider stopped at
  96 steps and 300 seconds, with a second 600-second ceiling behind it in the
  backend that the slider could not even express. Both take "no limit" now, and
  the backend honours it.

### Code mode

- **The console tool could not see what Chrome was showing.** Everything a page
  spawns reports on its own debugger session — a cross-origin iframe, a window
  it opens, a worker — and only the first was ever attached, so those errors
  existed in the browser and nowhere else. Reading the console also emptied it,
  so a model that looked twice was told it was empty while the error was still
  on screen.

- **A tall page's tiles no longer fail the round on Gemma-4.** Through MLX it
  cannot take more than one picture in a prompt: it encodes the first and then
  refuses the count, so the round FAILS. A full-page screenshot arrives as
  several tiles, which means every one of them failed, and the retry behind each
  failure is what a browsing session looked like from the outside. The engine
  reports the capability now, and a model that can only look at one tile is sent
  one and told so.

- **A long unattended run stops eating the renderer.** Every step card held the
  FULL tool result — up to 384 KB for a single file read, for every step, for
  the session, written to disk on each save — while showing 6000 characters of
  it, and every edit kept both whole copies of the file for its diff. That is
  how a run grows until the web content process is killed and comes back empty:
  no error, no notice, the turn simply gone and the mode reset to chat. Cards
  keep a bounded copy now; what the model receives is untouched, and the diff's
  +N/−M badge is still counted from the whole file. The mode survives a reload,
  an interrupted run says so on the way back, and a reload of the page is
  written to the error log so the next one leaves evidence.

- **The deep / standard switch was a decoration on models without a native
  ladder.** For those the rung was one bullet in a six-thousand-character
  system prompt, while the off switch rode on the last user message — where,
  as the code beside it says, the model decides whether to think. It decides
  how much there too: measured across five paired tasks, deep produced 0.95x
  the reasoning of standard on Qwen3.6 35B and was the longer of the pair once
  in five. The rung now arrives with the off switch, and the same measurement
  gives 1.52x on that model (5 of 5), 1.81x on Qwen3.5 9B and 3.20x on Gemma-4
  E4B through the other engine.

- **"Continue" after a pause no longer restarts the loop it was breaking.** A
  turn pauses when the model keeps issuing the same call, or keeps leaving out
  a required argument — and everything that had been trying to break that out
  lived in the turn and died with it. So Continue began the next one at base
  temperature, with the missing-argument ladder back on its gentlest rung,
  facing a transcript in which the model had just made the same empty call five
  times. The three worst settings at once. The rung carries over now, the first
  step samples hot instead of replaying, an identical call arriving straight
  after a resume counts as the second rather than buying six more free steps,
  and the turn itself says which loop it is resuming from and what to do
  instead.

- **Reasoning shown the way chat shows it.** A long thought used to grow until
  it pushed the steps below it off the screen; it now holds a short window
  pinned to the newest line, and opening it by hand releases that.

- **A recovery nudge stops shortening the turn it recovers.** Two paths stored a
  stripped copy of what the model wrote — removing the very markup the nudge was
  about, so the model was asked to fix a call it could no longer see — and a
  stored turn shorter than the generated one kills the prefix, so every
  remaining step re-read the transcript.

### Windows: a GPU crash lowers the offer instead of ending it

- **Issue #9.** A 26B model on a 12 GB card took the Vulkan driver down on its
  first load, and the reporter spent every session afterwards on the CPU with no
  way back. Two faults, one crash tripping both. The auto-tuner sized the
  offload from the card's TOTAL memory, ignoring what the desktop already held —
  the live figure was being collected for the hardware panel and never consulted
  for the decision; it sizes from what is free now. And the crash guard was a
  tombstone: written once, removed by no code path anywhere, while the warning
  told the user to update a driver that nothing would ever re-check. A crash
  now HALVES what the load was attempting rather than ending it — 40 layers
  becomes 20, then 10, then 5, then CPU — and the first load that survives on
  the GPU clears it, so a driver update, a closed game or a smaller model puts
  the card back in play by itself.

### Settings

- **The hover explanations stay in the window.** They were drawn as a
  pseudo-element on the label they belonged to, positioned `fixed` and clamped
  to the window — which cannot work here: a fixed box is positioned against, and
  clipped by, the nearest ancestor carrying a transform, and the panel's open
  animation leaves one on a modal that also hides its overflow. So the bubble was
  measured against the window, drawn against a field 362 pixels away, and then
  cut off by the panel's own edge. It is a real element now, outside the panel,
  measured rather than estimated.


## v2.1.2 — The model stops re-reading what it just did (2026-08-22)

### Code mode: a turn continues from the work the last one did

- **The agent stops forgetting what it just did.** Between turns everything it
  had actually done was thrown away — the follow-up arrived with the tool
  results gone and `(tools run: read_file, bash)` in their place, so the model no
  longer knew what any of those calls had returned and re-read files it had just
  read. A turn now hands back the exact message tail it sent and the next one
  continues from it, including when it was cancelled or errored halfway.

- **Carrying the exchange is cheaper than discarding it was.** The second turn's
  first step: 2058 prompt tokens with 2035 reused, 75ms, against a cold 208ms
  for the 97-token summary it replaces — all of it faster in wall time than
  throwing the context away.


### Prompts that reproduce what the model generated

- **Thinking off no longer costs a full prefill every turn.** Chaty prefills an
  empty reasoning block after the assistant header so the model skips straight
  to the answer, but a stored assistant turn was rendered without it — so round
  two diverged at that header and the whole conversation was read again.
  Measured at 0% KV reuse on Qwen3.5 and LFM2, and thinking off is code mode's
  default, so this was every turn of every coding session. Now 100%, verified
  across six local models on both thinking settings and on both engines. The
  block is probed from the template rather than named, because it is not one
  string: Qwen writes `<think></think>`, Gemma writes a thought channel, and a
  template that writes nothing must get nothing added.

- **LFM2's tool calls run.** The engine rendered control tokens as nothing, and
  LFM2 writes its calls as `<|tool_call_start|>[read_file(path='x')]<|tool_call_end|>`
  whatever the system prompt asks for — the 8B reasons at length about using
  Chaty's JSON form and then writes its own anyway. With the markers deleted the
  text read as ordinary prose and the call never fired. The llama.cpp engine now
  keeps them, as the MLX engine always has, and Chaty reads that syntax.

- **Thinking can be turned off on every local model.** Three things had to be
  wrong at once. `</think>` contains `/think`, so the probe for Qwen's
  `/no_think` soft switch matched every template that closes a reasoning block —
  LFM2 was handed a switch it has never heard of, and the engine flag stopped
  being sent on its behalf. The abliterated Qwen3 4B ships an empty chat
  template, and both mechanisms read template text, so neither fired. And the
  soft switch itself turns out to be the worse path even where it is native: it
  mutates the turn, so the next prompt diverges there (51-71% cache reuse against
  100%), and on two Qwen3 finetunes it did not suppress reasoning at all. The
  engine prefills the block itself now wherever it can.

- **Gemma-4 keeps its reasoning in history, on both engines.** The official
  templates strip it, which means the prompt can no longer reproduce what the
  model generated: 13% cache reuse across four chat turns on llama.cpp, 5% on
  MLX, against 100% when the turn travels whole. Answers stay correct with the
  reasoning there — stale reasoning is compaction's job, not the renderer's.

- **The thinking switch is read per mode, not once.** A conversation's layout is
  learned from the template, and learning it in one thinking position and reusing
  it in the other assumes the switch lives in what follows the last message —
  where Qwen keeps it. Gemma's template also changes the system turn, so a layout
  learned with thinking off carried the off system turn into the on position and
  the toggle did nothing at all. Each mode is learned and judged on its own now,
  and a mode that cannot be proven keeps using the template: a prompt that
  quietly ignores the switch is worse than a slow one.

- **A follow-up question no longer re-reads the conversation on MLX.** Two
  templates blocked it for different reasons: Qwen renders an assistant turn
  differently once it stops being the current query, so a 7856-character
  transcript diverged 161 characters in; Gemma strips the thought channel out of
  a stored turn, so the block its prompt ended with could never be put back.
  Chaty now lays a conversation out one message at a time, from a layout learned
  off the template and accepted only when it reproduces that template's own
  token ids — the same per-message rendering llama.cpp has always used for these
  models. Second turn's first step: Qwen3.5 2B 0% → 99% reuse (1587ms → 95ms),
  Gemma-4 26B 0% → 99% (4292ms → 216ms), Qwen3.8 27B already 99%. Both thinking
  settings; with thinking on the stored turn carries the opener the model
  continued from, or it is not what was generated. Four turns of arithmetic with
  reasoning in history answer correctly and in sequence — the check that matters
  here is not the clock.

### Vision: prefill that stops paying for the same screenshot

- **A screenshot the model has already seen is no longer re-encoded.** The
  llama.cpp media ledger recorded only the prompt, so the reply generated after
  it sat in the KV with nothing describing it — the next turn had to rewind past
  that tail before it could reuse anything, and a hybrid model cannot rewind, so
  it cleared the cache and re-encoded every live image on every round, including
  rounds carrying no new screenshot at all. Qwen3.5 4B spent 2826ms, 5596ms and
  5741ms on three consecutive tool-result rounds; the same three now cost 149ms,
  152ms and 153ms, and a fresh screenshot encodes only itself whether it is the
  first or the third.

- **Dropping stale screenshots was doing the opposite of what it was for.**
  Rewriting a message the KV already holds kills the cached prefix, and on
  llama.cpp it saves no encoding at all — that engine keeps every image whose
  identity still prefixes the new prompt. Evicting cost Gemma-4 685ms → 1422ms
  and Qwen3.5 2.9s → 5.7s, and threw a screenshot away for it. It now keeps them
  and evicts only when the context is being reclaimed anyway. MLX has no such
  choice — a call carrying pixels resets the model's rope state — so there it
  holds one, which is what stops a stale image being encoded again: 1799/3939/
  3988ms holding two against 1798/1821/1871ms holding one.

- Verified across every local vision model on both engines. Tool-result rounds:
  Qwen3.5 4B (GGUF) 150ms, Gemma-4 E2B 82ms, Qwen3.5 2B (MLX) 97ms, Gemma-4 26B
  289ms, Qwen3.8 27B 664ms — flat, cache reused. Screenshot rounds no longer
  grow with how many screenshots the session has taken.

### Context compaction

- **Compaction condenses the work instead of indexing it.** Code mode
  replaced dropped history with 60 characters per turn, which cannot carry a
  constant read out of a file or an approach already ruled out; the model now
  writes that summary, as it always has in chat. Compaction also freed exactly
  enough to slip back under the limit, so the next round went straight over
  again — it now works down to 60% of the limit. On an 8k window the same task
  went from 63 rounds and 633 seconds to 18 rounds and 132 seconds, same answer.

- **One budget for both modes.** Chat and code each estimated tokens their own
  way, and both under-read: measured against a real tokenizer, code mode read
  dense Chinese at 0.24x its true cost and chat mode read code at 0.67x. They
  now share one estimator that calibrates against the token count the engine
  reports every turn, so after one reply the budget is measured, not guessed.

- **A chat reply travels the way the model wrote it.** Chat mode stripped the
  reasoning out of every stored assistant turn, so the next prompt could not
  reproduce what had just been generated and every reply re-read the whole
  conversation — 0% cache reuse with thinking on, against 100% when the turn is
  kept whole. The templates that should not see stale reasoning already split it
  out themselves; Chaty was doing it first and destroying the prefix for it.

- **An attached picture counts as context.** One screenshot reaches the model as
  roughly a thousand visual tokens, and the budget looked only at text — a
  conversation carrying a few of them called itself comfortable while it was
  already over the window.

- **The chat summariser reads the beginning of the conversation.** It was fed
  the last 7000 characters of the stretch being condensed — the end, which was
  already being kept verbatim — while the opening, where you state the goal and
  the constraints, was dropped.

## v2.1.1 — An agent turn stops re-reading the conversation (2026-08-22)

### Code mode: prefill that no longer grows with the transcript

- **A tool result stops posing as the user, and the reply stops being erased
  from its own transcript.** Prefill crawled as the rounds piled up, and two
  habits caused it. The loop recorded each assistant turn with its reasoning
  stripped, so the next round's prompt could no longer reproduce what the model
  had just generated — the KV prefix died at the FIRST assistant turn, every
  step, and a model whose memory cannot rewind (the Qwen3.5 / 3.6 / 3.8 line,
  whose hybrid state refuses partial trimming) answered that by clearing the
  cache and re-reading the entire conversation. The transcript only grows, so
  each step cost more than the last. The loop also posted every tool result as
  a user turn, and templates decide "does this turn still belong to the request
  being answered" from the index of the last *user* message — so the result
  pushed that index past every assistant turn and the template discarded all of
  their reasoning, which also cost the model the thread of its own work between
  calls.

- **How a turn is written down is now probed, never assumed.** At load, each
  engine renders the same exchange with its OWN renderer and keeps the least
  invasive shape that makes the next prompt a true append — who speaks a tool
  result, and whether a turn's thinking travels in the body or in its own
  `reasoning_content` field. Qwen3.8 needs the field: its template reads
  thinking only from there and, unlike Qwen3.5, has no fallback that splits it
  out of the content, so an inline turn reached it as an empty thought followed
  by its own markup. A template with no notion of reasoning (Gemma 4), one that
  strips it either way (QwQ), or one that cannot render a tool turn keeps
  byte-identical output.

- **The MLX cache ledger records the reply it just decoded**, not only the
  prompt. Recording only the prompt made the generated tail look like excess
  the next turn had to trim — which a model that cannot rewind met with a full
  clear. Compaction gained a matching valve: with reasoning in the transcript,
  assistant turns are no longer small, so the OLDEST reasoning is reclaimed
  under real pressure while the most recent rounds keep theirs.

- Measured on every local model — 19 of them, seven families, both engines —
  with a fresh first-round cache before each measurement. Reused prompt tokens
  on the second agent step:

  | Model | Engine | Before | After |
  |---|---|---|---|
  | Qwen3 0.6B | MLX | 31 | 231 |
  | Qwen3.5 0.8B | MLX | 0 | 233 |
  | Qwen3.5 2B | MLX | 0 | 176 |
  | Qwen3.5 9B | MLX | 0 | 89 |
  | Qwen3.6 27B | MLX | 0 | 52 |
  | Qwen3.8 27B | MLX | 0 | 202 |
  | Qwen3.6 35B-A3B | MLX | 0 | 233 |
  | Qwen3.5 4B | GGUF | 0 | 62 |

  Only the genuinely new tail is computed, and the reused span grows with the
  transcript instead of the cost doing so. Gemma 4 (three builds), QwQ,
  Qwen-14B, Qwen3 4B/8B and Pepe report identical counts before and after.

- The llama.cpp engine now reports how much KV a turn reused, and can dump the
  prompt it rendered — the observability the MLX side already had, and what
  made the second half of this measurable at all.

## v2.1.0 — What the model actually wrote (2026-08-20)

### The MLX engine stops altering the model's own output

- **Every CSS class selector was losing its leading dot.** `.card {` reached
  the screen as `card {`, so a page the model had written correctly opened
  with no styling at all — and it happened on *every* MLX model, not one
  family. Two defects stacked. swift-transformers still defaults
  `clean_up_tokenization_spaces` to true when a tokenizer config omits it,
  while transformers and mlx-lm default it to false; that BERT-era heuristic
  rewrites `" ."` into `"."` inside the decoder, so a rule indented with
  eight spaces decoded with seven. The streaming detokenizer then derived
  each new piece by character count — and the eaten space kept the count
  level across the token carrying the `.`, so the dot was dropped outright.
  Chaty now writes the modern default in when a config is silent (an explicit
  setting is still honoured), and its detokenizer takes each piece from a
  verified common prefix, which makes a lost character impossible rather than
  unlikely. Measured against mlx-lm on the same prompt and sampling: class
  selectors went from 0 dotted / 12 undotted to 18 / 0, with indentation back
  to the reference's eight spaces.

- **The rendered prompt no longer gains a newline the reference never had.**
  Jinja comments carry no output and their `-` markers are supposed to eat
  the whitespace beside them; the Swift engine stripped the comment but not
  the whitespace, which put an extra `\n` at Gemma 4's system/user boundary —
  the same weights answering a subtly different prompt. Comment semantics are
  now applied before load, and the token sequence matches the reference render
  byte for byte. This reaches templates wherever they live: `chat_template.jinja`,
  `chat_template.json`, or the `chat_template` key inside tokenizer_config.json,
  in the order the stack itself resolves them.

- **The fallback generation path detokenizes the same way as the main one.**
  A vision model whose media placeholder can't be located takes a different
  route through the engine, and that route was still taking text from the
  library's character-count stream. It now drives the same media-aware
  iterator at the token level and does its own detokenizing.

- Every local MLX model — nine of them, four families — now renders prompts
  identical to the reference implementation, including the two whose templates
  the repair rewrites, which are checked against a reference render of their
  originals. `CHATY_MLX_DUMP_TOKENS=1` prints the streamed text beside a whole
  decode of the same token ids and whether they match: a self-check that needs
  no second runtime.

### Numbers and files that describe what you actually have

- **Opening a canvas in the browser stops leaving a copy behind.** The export
  was named after the clock, so every click on the same page dropped another
  identical file in the folder. It is named after its content now — the same
  page reopens the file already there, a different version still gets its own —
  and the folder keeps its newest sixty.

- **Settings → Data counted messages nobody could open.** Cancelling a reply
  and deleting that conversation in the same breath let the reply save *after*
  the delete, writing it back under an id nothing pointed at any more. Such
  rows are unreachable from every screen, yet they were counted: on one machine
  84 of 94. Messages can no longer be written for a conversation that is gone,
  the panel counts what's reachable, and startup clears what earlier builds
  stranded.

- **Model and database sizes are honest.** Model folders were scaled as if
  mebibytes were megabytes, shaving ~4.6% off each; the database reported only
  `chaty.db` while its write-ahead log — often the larger file — went uncounted.

## v2.0.9 — The model's own thinking dial (2026-08-12)

### Qwen3.8, on both engines, with its native reasoning ladder

- **The per-step output limit means what the think budget's zero means.**
  It used to install a hidden ceiling keyed to think depth (4096 / 6144 /
  8192) whenever it was left at zero, quietly truncating long reasoning and
  large file writes on models that could easily afford more — and the
  slider itself topped out at a hardcoded 12288 regardless of the model.
  Zero is now simply no ceiling of our own (the context window still bounds
  every step), the slider tops out at the loaded model's context window,
  and the think depth no longer moves it. The same sweep freed every other
  slider that was guessing what the model could do: the think budget
  (hardcoded 6000) and the GPU-offload layer count (hardcoded 80, which let
  you drag past layers a model doesn't have) now take their ceilings from
  the loaded model's context window and layer count. Sampling ranges and
  policy caps (max steps, shell timeout) stay fixed — those are ours to
  choose, not the model's.

- **Qwen3.8 loads and reasons correctly on GGUF and MLX alike**, and its
  three native effort rungs — `low`, `medium`, `xhigh` — are wired into the
  UI where they belong: Chat's thinking item grows a submenu of the rungs
  (the model's own ladder, not Chaty's generic intensities), and Code mode's
  think switch becomes off / low / medium / high. Both surfaces appear ONLY
  for models whose chat template actually declares the ladder — detected
  from the template text, never from the model name, so renamed finetunes
  are recognized and every other model keeps exactly the UI it had.
- **The rung reaches the model differently on each engine, and correctly on
  both.** MLX passes `reasoning_effort` as a chat-template kwarg. llama.cpp
  can't take custom kwargs — but the rung is only ever a sentence the
  template injects into the system block, and a default render already
  carries the `xhigh` one, so the GGUF path rewrites that sentence into the
  requested rung verbatim (`medium` = the template's empty-instruction
  branch, sentence removed). The result is byte-identical to what the
  official template emits for that rung.
- Proven on the real 27B: the ladder is reported at load, all three rungs
  answer correctly, and reasoning length tracks the rung (725 → 879 → 4661
  characters on the same question). Greedy decoding with a fixed seed
  reproduces a rung byte-for-byte and produces three different outputs
  across rungs — the prompt really is changing. A Qwen3 GGUF reports an
  empty ladder and behaves exactly as before.
- The Qwen3.5+ family test now parses the minor version out of the
  architecture instead of listing releases, so 3.8 (and whatever comes
  next) inherits the paradigm without another patch.
- **tiktok-video skill**: upstream's Ken Burns judder fix rides along — a
  4× zoompan canvas with smoothstep easing takes the worst frame-to-frame
  velocity step from 1.3px to sub-pixel.

## v2.0.8 — Imperfect models, met halfway (2026-08-10)

Started as v2.0.7 hotfix rounds and grew into its own release: a wave of
model-adaptation work — broken quants healed, mute models explained,
alien reasoning markup parsed — plus coding-and-canvas diagnostics that
point at real lines instead of looping or shrugging.

### Model adaptation: heal, diagnose, adapt

- **A mute model now explains itself.** A generation that degenerates into
  pure whitespace (the broken-conversion signature) is aborted after 32
  tokens with a plain-language diagnosis streamed into the chat, instead
  of a silent screenful of nothing — and model families with known engine
  compatibility gaps (MiniCPM5 GGUFs: even the official file degenerates
  on the bundled llama.cpp; MiniCPM 1–3 exported as plain llama) get a
  warning at load that points macOS users to the MLX builds, which run
  perfectly. Traced end-to-end against upstream llama.cpp with the owner's
  own downloads; healthy models verified unaffected.
- **LFM2.5 MLX quants load now — two converter artifacts, two heals.**
  The community quants ship a text-only weight tree with every key wearing
  a VLM-style `language_model.` wrapper (the loader died with
  `keyNotFound(model.embed_tokens.weight)`), and a config that says
  `intermediate_size` where the engine's LFM2 reader only understands
  `block_ff_dim` (weights then failed shape validation). Chaty now strips
  a UNIFORM wrapper in place — safetensors headers are renamed and padded
  back to their exact original length, so a multi-gigabyte model costs a
  kilobyte-sized write and the tensor data never moves — and mirrors the
  FFN width into the field the engine reads. A real VLM always carries
  vision-tower keys, so the uniform-wrapper condition never touches one.
  Verified on the failing 2.6B (loads, chats, computes) with the
  previously-working 8B MoE confirmed byte-untouched.
- **A vision model missing its processor config now heals itself.**
  Community MLX quants sometimes ship a VLM checkpoint without
  `preprocessor_config.json` — the load died with a bare
  `configurationFileError` and the model was unusable. For families whose
  preprocessing values are architecture constants (Qwen3-VL, and now the
  whole Gemma 4 line) the sidecar synthesizes a minimal config next to the
  weights and vision simply works — verified end-to-end on a real 26B
  Gemma 4 quant that used to fail: it now loads in seconds and answers
  both text and image questions correctly. Families without a healing
  recipe degrade to text-only chat with a plain-language notice instead of
  refusing to load.
- **Gemma 4's reasoning chain parses completely now, everywhere.** The
  channel-style thought markup Gemma 4 (and Harmony) stream had three
  leaks: a runaway generation that re-opens its thought channel spilled the
  second round of reasoning into the visible answer; a close marker
  followed by prose starting with "final"/"thought" swallowed that word as
  markup; and a generation cut mid-thought showed the whole unfinished
  reasoning as the answer (Code mode's step text was the loudest victim).
  The normalizer now walks every reasoning span sequentially, half-typed
  markers are held back while streaming instead of flashing `<|chan` into
  the answer area, and Deep Research + Podcast — which stripped reasoning
  with a bare regex — now go through the same normalizer. Locked by a
  12-case unit suite over the real template shapes and re-verified live in
  Code mode on both Gemma 4 engines (GGUF E4B and MLX 26B): thought panel,
  prose and finals all clean.

### Coding & Canvas: errors that point somewhere

- **No canvas error stays anonymous — the whole map, not just the easy
  half.** Verified class-by-class against a 17-way error matrix on both
  engines (Chromium replica + a WKWebView hand-pass): classic scripts run
  inside a line-preserving guard so TOP-LEVEL throws finally name their
  line (a reported error-collection page turned out to be one giant
  invisible SyntaxError); inline `on*=` attributes are rewritten in place
  (which also cured WebKit's off-by-one for attribute-compiled code);
  dynamically-injected handlers — `el.onclick = fn`,
  `setAttribute('onclick', …)`, `innerHTML` with handlers, string-form
  timers — are instrumented at their entry points; observers
  (Mutation/Resize/Intersection/Performance), media and Worker `on*`
  properties and `requestIdleCallback` join the trap. The console itself
  grew up too: `console.error(new Error(…))` shows the real stack instead
  of `{}` (WebKit stacks carry no message line — one is prepended),
  objects and DOM nodes render DevTools-style, every console line carries
  its `@canvas:LINE` call site, and eval'd code is labeled `canvas:eval`
  instead of impersonating line 1. Scripts whose wrapping would change
  scoping semantics ('use strict', let/const shared across scripts,
  modules) are left alone and named in the Fix digest. And a repeated
  error folds into a ×N badge devtools-style instead of flooding the
  console — the frame budget counts unique lines, so one broken interval
  can't silence every later, different error.
- **Canvas console errors now point at the exact line.** WebKit anonymizes
  every uncaught error inside the sandboxed preview to a bare
  "Script error." — no line, no stack, and several distinct bugs collapse
  into identical, useless entries. The preview now routes the async entry
  points where interaction bugs live (timers, rAF, microtasks, event
  listeners) through a same-realm guard that catches each error with its
  full stack, reports it with USER-source line numbers (the injected
  shims' own line offset subtracted), and rethrows unchanged. Duplicate
  follow-ups are dropped on both engines (WebKit's anonymized echo,
  WebView2's detailed one), shim-internal frames never leak into stacks,
  and the remaining anonymized class (top-level statements, inline on*=
  handlers) is named in the Fix digest so the model audits the right
  places. The whole injected stack (storage shim included) now rides
  inside ONE counted block, so the calibration survives every wrapper —
  the first cut left the storage shim outside it and a 4-line repro
  reported line 16. And a page that throws several errors says so in the
  fix banner ("… — N errors total") instead of showing only the first;
  the Fix button already handed the model every error. Proven by behavior
  unit tests, a live-browser replica of the sandboxed preview, and a
  hand-verified WKWebView pass: throws reported once each, at their exact
  source lines (inline on*= attribute code can sit one line high — a
  WebKit quirk of attribute-compiled scripts).
- **`browser_navigate index.html` now opens the file instead of looping.**
  Models routinely pass a bare filename when asked to test the page they
  just wrote — and the resolver checked it against the app process's
  working directory (never the agent's workspace), so `index.html` became
  `https://index.html`, a DNS error, and an endless retry loop. Relative
  paths now resolve against the workspace, a bare name with no path finds
  its unique match anywhere in the project (`app.html` → `dist/app.html`;
  several matches ask which one), a file that resolves nowhere gets a
  plain-language error teaching the right form instead of a DNS guess, and
  scheme-less `localhost:8000` finally gets `http://` instead of an
  `https://` guess that dies on TLS. Real URLs, absolute paths and
  websites behave exactly as before — proven by a resolver unit suite and
  a live-Chrome pass over all four shapes.

- **The tiktok-video skill now follows its upstream on its own.** The
  skill's support files (scripts, references, examples) have always been
  byte-for-byte mirrors of the public upstream repo — and every upstream
  fix used to wait for a Chaty release just to ride along. Online machines
  now check upstream quietly (at most once a day), download complete
  verified trees into app data, and `use_skill` materializes the freshest
  layer; offline or failing networks fall back to the bundled files
  without a sound, incomplete or oversized fetches are rejected outright,
  and `CHATY_SKILL_SYNC=0` turns the whole mechanism off. The model-facing
  SKILL.md stays bundled (it is a Chaty-owned rewrite; script CLIs are
  stable upstream). Proven end-to-end against the live repo — the very
  first sync picked up an upstream Ken Burns judder fix that no longer
  needs a repack to reach users.
- **tiktok-video skill: the video speaks the USER'S language.** Upstream
  sync — `lang` no longer silently defaults to Chinese: the storyboard
  must state it explicitly (the pipeline stops with a pointed message
  otherwise), and the skill doc now opens with the rule: an English brief
  means an English video — hook, captions, badges, voice — whatever
  language the docs themselves are written in.

## v2.0.7 — Falado em português, auditado por completo (2026-08-08)

### The UI speaks Brazilian Portuguese

- **Community-contributed pt-BR localization** by [@magisph](https://github.com/magisph)
  (#6, #7): 194 UI strings covering the core UI, settings, Code mode and
  Canvas — with a new locale architecture where community languages are
  optional per key and fall back to English, so partial coverage never
  shows a blank. The language switch is now table-driven; the agent/model
  layer deliberately stays zh/en (prompt quality follows model training
  data, not the UI language). `npx tsx scripts/l10n-status.mts pt` shows
  what's left, and the README now ships in Portuguese too.

### A full-app audit, before users could find any of it

- **Downloads can no longer hang forever.** Six HTTP clients (model
  downloads, the repo-metadata call, the embedding-model fetch, the update
  check, the installer download) had **no timeout at all** — a stalled CDN
  read as "download stuck at 43%" until restart, an unreachable GitHub
  held "checking for updates…" indefinitely. Streaming paths now use a
  connect + between-chunks timeout (a big model on a slow line is still
  fine; a silent connection errors out), metadata calls a plain one.
- **The frontend test suite finally runs in CI.** 577 unit tests — the
  agent-loop harness, the wrap-up gates, the i18n contract, the
  skill-bundle drift lock — had never been wired into CI; guards designed
  to turn CI red only ever ran on the dev machine.
- **Windows and Linux now RUN the tests before a release, not just compile
  them.** Development happens on a Mac; the platform jobs executed nothing.
  Both now run the full no-GPU test suite (the Windows job exercises the
  tasklist pid checks, APPDATA paths and the GPU crash guard for real),
  the frontend job builds and tests on Windows too, and a new
  Windows-native orphan-browser sweep test covers what the Mac can't.
  Line endings are pinned so a CRLF checkout can't fake a drift failure.
- **Images inside Chrome-made PDFs finally extract.** Every PDF produced by
  Chromium's "print to PDF" (web receipts, statements, saved articles — a
  huge share of real documents) had its embedded images silently dropped:
  the PDF library's own decompressor rejects those streams. Chaty now
  inflates them itself, so the knowledge base and chat attachments can see
  charts inside such files. Found by finally running the repo's
  real-machine test suite — 60 ignored integration tests across web fetch
  (13 live sites), search, downloads (xet fallback + cancel), MCP (live
  server + store certification), browser CDP, llama agent E2E, MLX
  (8 sidecar lifecycle/vision tests), PDF/OCR — all green after fixes.
- **The knowledge base and voice pipelines got their first real tests
  ever**: a semantic probe through the actual bge-m3 embedder (kitten≈cat
  must beat kitten≈carburetor) and a full Kokoro-TTS → Whisper-STT
  round-trip — both green, both staying in the suite.
- **Headless-browser hardening for new Chrome**: the standard
  anti-throttling launch flags plus CDP focus emulation (the same defaults
  Puppeteer ships), guarding screenshot capture against Chrome ≥150's
  frame-parking on static pages.
- **Real-surface smokes now part of the audit**: the GGUF/llama.cpp path
  (load → generate → cancel mid-stream → regenerate), the key-less search
  chain, article extraction, and a full UI walkthrough in English and
  Portuguese (every settings tab, Code mode, Canvas) — all green.
- Engineering debt swept: 29 dead i18n keys deleted (translators would
  have translated them for nothing) and a **dead-key CI guard** added — a
  defined-but-unreferenced key now fails the build, closing the asymmetry
  that let feature rewrites orphan their strings silently (the guard's
  first run caught 8 keys the hand audit had waved through). The last
  copy-pasted browser UA was consolidated, and skills materialized into a
  workspace now carry a `.gitignore` so derived scripts never pollute the
  user's repo.
- **The new platform defenses paid for themselves on their first flight**:
  Windows CI's first real test run caught the Windows `build_command`
  skipping the npm/electron cache redirect that macOS and Linux apply —
  fixed, three platforms now behave identically.

## v2.0.6 — One sentence in, a finished video out (2026-08-06)

### New official skill: `tiktok-video` — 一句话出成片

- **One-line brief → finished vertical video.** The coding agent can now
  deliver complete TikTok/抖音/Shorts videos: it writes the script and
  storyboard, downloads free stock footage (Openverse, Wikimedia, NASA;
  Pexels/Pixabay with a key), synthesizes the voiceover (Chinese & English,
  word-level timestamps), renders karaoke captions, picks CC-BY music, and
  composes a loudness-normalized 1080×1920 MP4 with ffmpeg — attribution
  block included. Requires `ffmpeg` + `python3`; zero API keys needed.
- **Directory-shaped skills.** Official skills can now ship runnable support
  files (scripts, references) alongside their SKILL.md. The scripts are
  materialized into `<workspace>/.chaty/skills/<name>/` the first time the
  skill is used — content-hash keyed, so upgrades refresh and unchanged
  bundles cost one read — while model context only ever carries the one-page
  procedure. A user skill with the same name still shadows the whole thing.
- **Editor-grade review is part of the recipe.** The pipeline halts for a
  storyboard-vs-assets review (`view_image` on generated contact sheets for
  vision models), and `check.py` audits every asset's source title against
  the scene's keywords — an off-topic pick (an oil painting titled nothing
  like your subject) is flagged with a ready-to-run refetch command, which
  is how a text-only model reviews footage it cannot see.
- **Pipeline v2 (upstream merge): the videos stop feeling static.** Scenes
  are now multi-shot — each keyword is one visual and the video cuts every
  ~3 seconds — with crossfade transitions, a synthesized transition whoosh
  (`sfx`), stamped listicle badges (`badge: "第1名"`), an opt-in sticky
  topic bar, and a raised publish bar (45–75s, 6–9 scenes, 2–3 shots each).
  Refetch got shot-precise (`--scene 3 --shot 2`), and a refetched shot
  remembers the query that chose it, so a hand-picked replacement never
  re-flags against the storyboard's original words.
- **Pipeline v3 (upstream merge): rhythm and rigor.** Cuts snap to the
  music's beat grid (measured: 10/10 cuts within 15ms) — BGM can now be
  style-searched from CC catalogs ("trap", "lofi chill"; ccMixter/Jamendo,
  rhythm-screened so beatless tracks are skipped) with the classic mood
  table as default, plus 抖音-signature `spedup`/`slowed` vibes. And a
  verify-first workflow: every concrete claim in the script must be checked
  against live sources before writing, with URLs recorded in the storyboard
  and surfaced in the report for the user to audit.
- **Real video footage without an API key (upstream merge).** Three keyless
  motion sources join the providers: Wikimedia Commons video transcodes,
  NASA's public-domain video library, and the Prelinger historical archive —
  with negative-word query filtering ("lightning storm -satellite") to dodge
  the satellite-map flood, and an `"approved": true` manifest override so a
  hand-verified shot can silence a false title flag (eyes outrank text).
- **The off-topic audit fires at fetch time, not just delivery time.**
  `assets.py` prints the same OFF-TOPIC flags the moment assets land —
  before a compose cycle is spent on a wrong pick — and the flags print
  ahead of the preview-sheet build so a sheet failure can't eat them.
- Proven end-to-end with real-model sessions (35B): skill discovery →
  use_skill materialization → venv setup → pipeline → delivered 27–41s
  videos, three for three; the bench driver ships as
  `bench/coder/tvbench.mts`.
- Audit hardening: the skill bundle is drift-locked by test (edit
  `resources/skills/` without rebundling → CI red), `__pycache__`/`.pyc`
  can never ride the bundle again, and the Windows venv path
  (`.venv/Scripts/python`) is called out in the procedure.

### Full-app audit

- **Orphaned headless browsers are reaped at startup.** Every exit path
  that skips destructors — the exit handler's `_exit()`, a crash, a killed
  bench bridge — used to leave the headless Chrome tree running and its
  profile dir behind (16 helper processes and 14 profile dirs stood on the
  author's machine when this was found). Startup now kills any browser
  whose owning Chaty is gone — by creator-pid liveness, so a concurrently
  running instance keeps its own — and removes the leftover profiles.
- **Chat history that fails to save says so.** A failed conversation/message
  write used to vanish into the console; the message sat in the UI and was
  gone after restart. Now it lands in the error log and warns once per
  conversation — same treatment code sessions already had.
- Audited clean: the TS↔Rust IPC contract (three-way: calls, commands,
  registration), i18n key completeness, every non-test `unwrap` in hot
  paths, JSON.parse guards, event-listener balance, async-blocking sleeps,
  store/download error propagation and partial-file handling.
- **Unit tests can no longer write the real error log.** `append_error`
  compiles to a no-op under `cargo test` — after a third test run stamped a
  false "gpu crashed" entry into a real user log, the guarantee moved from
  discipline to the compiler. The GPU guard's state machine is pure now;
  its Windows caller does the logging.
- The video skill's asset fetch dedupes by content hash, so the same image
  arriving via two different URLs can't appear twice in one video.

## v2.0.5 — Functions or it didn't happen (2026-08-05)

v2.0.4 made the agent ship an app that launches. This release makes it ship
an app that **works**: every basic function must be executed — tested,
clicked, or invoked with real inputs — before the turn may end, on every
stack. Proven the hard way: a six-wave, five-stack matrix of real-model
deliveries (SwiftUI desktop, browser app, Python CLI, Node API, Rust CLI),
each product rebuilt, launched, and function-tested by hand.

### The functional bar

- **Executed proof or it isn't done.** An app-scale delivery with a green
  build but zero test runs, zero real invocations, and zero browser
  walkthroughs is stopped at the door — twice if needed. Green test suites,
  real CLI runs, `curl` probes, and browser click-throughs count; compile
  receipts don't.
- **A single-file page is an app too.** Delivering an `.html` now asks for
  the browser walkthrough even with no dev server running — the wave-1
  escape (a 387-line todo app shipped sight-unseen in two steps) turned into
  wave-2's model clicking through every feature and reloading to prove
  persistence, unprompted.
- **New official skill: `debug-playbook`.** The right debug method per
  symptom — compile errors by file:line, crashes by stack frame, logic bugs
  by failing-test-first — plus per-stack functional verification recipes,
  the `curl -f` 404 trap, route-params-are-strings, and a cleanup rule so
  test data doesn't ship.
- **The mac-app skill grew a functional chapter.** Core logic in plain
  testable types, an XCTest target wired into `Package.swift`, platform
  pinned to macOS 14 up front, and the two SwiftUI patterns small models
  reliably fumble (editable list bindings, master–detail selection) as
  copy-ready snippets.
- **Swift joins the post-edit syntax gate.** A brace-broken file now warns
  the moment it is written — syntax-only parsing is banned as verification
  but is exactly right as a tripwire.

### The delivered app must be the delivered code

- **Stale artifacts stop counting.** Editing sources after the last build
  and then packaging/launching the OLD binary (the minesweeper session:
  `swift test` refreshes debug, the release binary in the bundle stayed
  old) now draws an immediate warning, clears nothing, and the wrap-up gate
  demands rebuild → re-package → re-launch before delivery — release paths
  require a release-flavored build, test-file edits don't stale anything.
- **No-op repeats soft-lock instead of killing the turn.** Identical
  re-sends of a failed command, an unchanged file write, or an unchanged
  file read get step-consuming redirections (fix the code at the file:line /
  move on / act) — the turn survives to actually finish.
- **Hand-rolled `.xcodeproj` gets intercepted at the keystroke** and steered
  to SwiftPM (with husk cleanup); the mac-app skill now carries the
  three-target `Package.swift` template (Core lib + executable + tests),
  the `public`/`import` cross-module rules, and the platform pin — the
  recurring Swift scaffold deaths, each mechanized away.

### Windows: a broken GPU driver no longer takes the app with it

- **Crash-marker fallback (issue #5).** A model load that kills the process
  (Vulkan driver abort) is detected on the next start; GPU offload is
  blocked persistently, the load reruns on CPU, and a notice explains what
  happened. One crash maximum, then it just works.
- **Automatic error log.** Panics, front-end errors, model-load failures
  (GGUF and MLX sidecar, every OS), and crash post-mortems are recorded to
  `logs/chaty-error.log` (size-capped): open it from Settings → General,
  and the new GitHub issue template asks reporters to attach it. On macOS,
  a native crash that kills the process before any hook can run (Metal,
  sidecar, WebKit) is picked up on the next start from the system's
  DiagnosticReports and pointed to from the log.

### Delivery discipline tune-ups

- Leaked planning prose ("当前编译错误…解决方案…") is intercepted before it
  can pose as a final answer — widened trigger set from live transcripts.
- Functional receipts, walkthrough detection, and the second-shot gate all
  ride the same wrap-up machinery; small tasks stay entirely friction-free
  (verified: a simple script task runs 6 steps, zero interventions).

## v2.0.4 — Ship something that runs (2026-08-04)

A release about the difference between "it compiles" and "it works". We took
one real failed delivery — a calendar app that shipped with compile errors
after the model waved itself through with a syntax check — reproduced it
twenty-four times against the live model, and turned every failure into a
mechanism. The bar at the end: a **packaged app that actually launches**,
built the incremental way, on every stack.

### The deliverable is a running app

- **New official skill: `mac-app`.** The full recipe for macOS app delivery:
  scaffold → verify → feature → verify, SwiftPM-to-`.app` packaging, and a
  launch check that must print `LAUNCH OK` before the turn may end. The loop
  surfaces it the moment an app entry point is written, and the wrap-up gate
  refuses an app delivery with no `.app` bundle in the tree.
- **Feature → verify → next feature.** After four unverified source files the
  loop reminds once; after a red result it names exactly the files edited
  since the last green check ("suspect these — don't touch what already
  passed"). Small tasks never see either.
- **`validate_change` now speaks Swift, TypeScript, and Go.** Xcode projects
  get a real `xcodebuild`, SwiftPM gets `swift build`, bare Swift gets a
  whole-set typecheck; TS projects without tests get `tsc --noEmit` (vitest
  transpiles without typechecking); Go modules get `go build ./...`. Package
  manifests and `*Tests` are excluded from bare typechecks — no more phantom
  errors on healthy projects.
- **Verification can't be faked.** A failed build is a debt, not a receipt:
  only a green run clears the run-check ledger. Syntax-only probes
  (`swiftc -parse`, `node --check`, `py_compile`, `ruby -c`, `php -l`) and
  `--version` calls don't count, and the model is told so the moment it tries.
  Re-sending a failed build verbatim gets the honest advice: the error lives
  in the code at the file:line named, not in the arguments.

### The sandbox stops sabotaging builds

- **Xcode, SwiftPM, and macro builds work inside the agent sandbox.**
  DerivedData writes are allowed, SwiftPM and the Swift macro plugin server
  no longer die on nested sandboxing (`SwiftData` / `@Observable` code used
  to false-red with "external macro implementation could not be found"), and
  npm/electron caches are redirected to writable temp dirs — `npm install`
  and electron's postinstall download now succeed on the first try.

### The agent wastes fewer turns

- **Default step budget: 32 → 64.** App-scale one-shots kept dying one error
  from green at the old ceiling; existing installs on the old default are
  migrated automatically. Two steps before the ceiling the loop orders a
  wind-down: verify and deliver, don't start new files.
- **Trance breakers.** Plan-echo now shows a literal first-action call;
  re-sending an identical plan soft-locks the tool instead of killing the
  turn; five consecutive look-only steps get an "act now" break; a
  near-identical full-file rewrite is accepted with a tip instead of bounced;
  an `rm` that swallows files written this turn triggers an immediate
  accounting; and an "answer" that opens with planning prose ("让我先…" /
  "The user wants me to…") is intercepted once — act, or write a real
  summary.

### Small fixes that rode along

- The updater now ranks `2.0.4-beta` below `2.0.4` instead of equal to it.
- MCP over HTTP parses SSE events whose JSON spans multiple `data:` lines.
- A second call to a busy MCP server now says "busy — retry", not the
  misleading "not connected" that sent models off reconnecting.

### The sandbox was innocent (audit follow-up)

- **Permission errors get correct attribution.** When a command hits
  "Operation not permitted", the loop now explains on the spot what the
  sandbox actually restricts (writes outside the workspace — nothing else)
  and that screen capture / automation denials are macOS privacy
  authorization, not the sandbox — so the model adapts instead of declaring
  the task impossible and switching stacks.
- **A blank browser refuses to play system camera.** `browser_screenshot` /
  `browser_snapshot` with no page open now return a teaching error: browser
  captures show the embedded web page only, never native windows — verify a
  native GUI with the launch + stay-alive check.
- **Parallel half-implementations get called out.** Starting a second app
  stack while the first is still in the tree triggers a warning: fix the
  existing one, or state why and delete it — one complete implementation per
  delivery.
- **Byte-identical rewrites soft-lock instead of killing the turn**, with a
  "that file is already on disk — move on" redirect.
- **A failing session save is no longer silent.** If the transcript cannot
  be written to disk you now get one clear warning instead of discovering
  the loss later.
- **Raw `swift build` / `swiftc` now just work in the agent shell.** The
  nested-sandbox defusal that `validate_change` already used is applied to
  the model's own commands too — no more "SwiftPM has sandbox issues, let me
  try Electron" defections.
- **Sessions exist from the first message.** Sending the first message now
  writes the session to disk, names it, and shows it in the sidebar
  immediately; every step persists (debounced) during the run — a paused or
  crashed first turn no longer loses the whole transcript.
- **A pipe can't launder a failed build anymore.** `swift build | tail`
  exits 0 through the pipe; an exit 0 whose output carries compiler-failure
  signatures no longer counts as verification.
- **The whole toolchain class is whitelisted, not one victim at a time.**
  Cargo's registry, rustup, Go modules and build cache, Gradle/Maven, Dart
  pub, user gems, bun/pnpm/yarn/deno stores, pip/uv/poetry caches,
  Playwright/Puppeteer browser downloads, node-gyp, CocoaPods, composer —
  writes to these tool homes and caches are now allowed inside the agent
  sandbox (live-verified: cold-crate `cargo build` and
  `gem install --user-install` both worked end to end). Raw `xcodebuild`
  additionally gets script-phase sandboxing and Swift macro flags threaded
  through automatically. The hard edge is unchanged: Documents, dotfiles,
  `~/.ssh`, system paths, and other apps' data stay off limits.

## v2.0.3 — Cards on the table (2026-08-02)

A small release with two very tangible things: the agent learns a new craft,
and the canvas stops forgetting.

### New official skill: cardlet

- **Text in, carousel cards out.** The `cardlet` skill turns notes, threads,
  or an article into polished social-media card images (小红书 / Instagram /
  square / story sizes) through the Cardlet HTTP API — plain bash + curl, no
  browser involved, PNGs saved straight into the workspace. Ships enabled;
  toggle it in Settings → Code → Skill files. Free tier renders with a small
  watermark; a Cardlet Pro code removes it and unlocks the extra templates.
- The `use_skill` correction example now names a skill that actually exists —
  the made-up example taught small models to call a tool that wasn't there.

### The canvas remembers

- **Canvas version history survives an app restart.** Every design-canvas
  session (v1, v2, …) now mirrors to disk as you iterate; reopening the same
  document after a restart brings the whole version rail back. The newest
  hundred sessions are kept; persistence failures never interrupt the canvas
  itself.


## v2.0.2 — Spin control (2026-07-29)

A patch release about wasted rounds. We instrumented the agent loop, ran the
current model against real tasks, and fixed every failure shape the raw
transcripts showed — plus the delivery habit the webapp release didn't cover.

### The agent stops spinning

- **The parser now reads eleven more real-world tool-call shapes.** Local
  models fuse XML attributes into JSON (`{"name="grep"…}`), drop the
  `arguments` key, stutter the opener, ship the arguments as a second object —
  or as a whole second `<tool_call>` block. Every shape came from a raw
  transcript dump; every one now parses with the arguments intact. A sweep
  test drives all shapes across every tool with required arguments, so no
  repair is tuned to one lucky tool.
- **An empty completion is a glitch, not an answer.** Zero tokens — or an
  empty think block and nothing else — used to end the task silently with a
  blank reply. Now it retries hotter; three in a row pause with a real
  message and a working Continue.
- **The missing-argument ladder learned to forgive.** A tool disabled after
  empty-argument calls re-arms once the model makes real progress with other
  tools — with a total cap so the second chance can't become an infinite one.
  Seven more tools (outline, glob, bg_output, bg_kill, browser_click,
  browser_type, browser_eval) join the guarded set, with alias awareness so a
  legitimate `code`/`expr`/`expression` never gets blamed.

### Run it before you ship it

- **Code that was never run gets one honest question.** Ending the turn after
  writing real code (two files, or about a screenful) with zero execution —
  and `ls` does not count as execution — earns exactly one nudge: validate,
  run it, or say why a run isn't needed. Small single-file edits, docs and
  config never trigger it; it fires once, then your answer stands.

### Your budgets, your rules

- **Think budget (Settings → Code).** A hard per-step ceiling on thinking
  tokens. Over budget the think block closes gracefully: the reasoning stays
  in context and the model acts on it — nothing discarded. The old built-in
  3000-token cutoff that beheaded legitimate long reasoning is gone; if you
  want a ceiling, it's yours to set.
- **Per-step output limit (Settings → Code).** The generation budget per
  agent step is now yours too: 0 = auto by think depth, any value clamped to
  the context window.

### Small fixes

- An open dropdown in Settings no longer hides under the cards below it (the
  pane entrance animation trapped its stacking order — the voice picker was
  the visible victim).
- Chat now always sends ONE system message. Qwen3.5/3.6 chat templates
  reject a second system turn, so any two of attachment / web-design mode /
  custom system prompt / web search together failed on MLX with
  "System message must be at the beginning" — the fragments merge now
  (and GGUF models get a cleaner, standard prompt out of it too).
- An MLX runtime error no longer kills the engine. Metal-level failures
  (out-of-memory on a big model, mid-eval errors) used to crash the whole
  sidecar ("MLX 引擎意外退出"); they now surface as a plain per-round
  "generation failed" with the real reason, the model stays loaded, and a
  retry just works.
- Screenshots respect the memory you actually have left. When the Metal
  working-set ceiling minus the loaded weights leaves under 8 GB, the vision
  pixel budget halves to 0.5 MP — the same screenshot round measured 43%
  faster with element reading intact, and the encode transient that pushed a
  35 GB model over the line on a 48 GB box halves with it. The same model on
  a bigger machine keeps the full budget; a mid-size model on a small box is
  protected too.
- Tall pages arrive in legible pieces, not one blurry strip. A full-page
  screenshot of a many-screen page used to squeeze into ~350 px of width —
  the model misread prices off it. It now splits into viewport-sized
  segments (boundaries seek the blank gaps between sections, so nothing is
  ever cut in half), every pixel kept, each segment sharp. Snapshot gets its
  proper billing for quick viewport re-checks.
- The camera waits for the page to finish appearing. Reveal-on-scroll
  animations raced the capture and whole sections photographed blank — the
  model then faithfully reported content that "wasn't there". Animations are
  frozen at their end state before the shot; on the page that exposed all of
  this, element extraction went from partial to perfect.
- The canvas preview scrollbar finally matches the page. Native subframe
  scrollbars answer to the top document's color scheme, the window, and the
  stage behind them — never to the previewed page — so a dark page kept a
  glaring white bar through two earlier fixes. The preview now paints its
  own: track in the page's background, thumb in translucent ink, on any
  page, in any theme. The app also declares a proper color-scheme per theme,
  so native widgets everywhere stop assuming light mode.


## v2.0.1 — The webapp workshop (2026-07-28)

A patch release focused on one thing: making Code mode genuinely good at
building and debugging local web pages. Every fix below came out of live
walkthroughs — reported, reproduced, fixed, and re-verified the same night.

### The agent stops stalling on dev servers

- **Foreground dev servers auto-move to the background.** Start a server with
  plain `bash` and ~10s later it's a tracked background job — output so far,
  job id, and how to continue, instead of a 120s stall that ended with the
  server killed. Detection is two-track: server banners are the fast path, a
  listening-socket probe is the ground truth (banner-silent servers like a
  piped `python3 -m http.server` are caught too).
- **No more zombie servers.** A shell that exits after `server &` used to
  leave the server squatting its port forever. Survivors of the command's
  process group are now adopted as `[detached]` background jobs — visible,
  killable, and reaped on workspace switch or app exit.
- **`browser_refresh`** — the missing reload verb. True hard refresh
  (cache ignored) with the same page digest as navigate; after editing local
  files, re-screenshotting the stale DOM proves nothing and the agent now
  knows it.
- **Page errors come to the model by themselves.** On pages you own
  (localhost / local files), browser interactions auto-attach new console
  errors, exceptions and dialogs to the tool result — deduplicated, and
  labeled honestly (a dialog your click triggered is not an "error"). Other
  people's websites stay noise-free; `browser_console` still shows everything.
- **Plans stop being decoration.** `update_plan` echoes live statuses back to
  the model, and a one-shot wrap-up check bounces a premature final answer
  when todos are unfinished or page edits were never walked in the browser.
- **Fewer stuck loops.** Empty-argument tool calls get an escalating
  correction ladder (example → switch tools → tool disabled this turn) and are
  never executed; repeat-intercept advice no longer suggests the very tool
  being repeated; the tool-call parser survives real local-model output shapes
  (flat fields with an empty `arguments`, missing closing brace) instead of
  burning rounds on them.

### Canvas: a debugger you can trust

- **The console pipeline reports again** — a regression that silently killed
  error capture inside the preview is fixed, with a syntax gate on every
  injected shim so that class of bug can't return.
- **Complete errors, one honest Fix.** Error entries carry full stacks; the
  Fix button bundles every distinct problem as a numbered list and instructs
  the model to fix all of them in one pass. A parent-side syntax precheck
  recovers the real SyntaxError text (with the script-block index) that
  WebKit anonymizes to "Script error." inside the sandboxed preview.
- **The red badge means broken.** Uncaught exceptions, unhandled rejections,
  failed resources and syntax-precheck hits light it; `console.error()` /
  `console.warn()` prints render in the tab but never badge.
- **Hand-editing feels right.** Selection no longer drifts off the glyphs on
  long documents (integer line metrics, no soft-wrap), and the caret's line
  carries a highlight stripe.
- **Close means clean.** Reopening a canvas no longer stacks duplicate
  console entries — closing the panel resets its console state.

### Small fixes

- The MCP server toggle knob sits correctly on its track again (Settings →
  Code).
- The Canvas syntax precheck now compiles only classic scripts —
  `type="module"`, JSON and template blocks are pages, not faults, and no
  longer light a phantom badge or feed bogus entries to Fix.
- The agent's PATH resolves the newest nvm Node numerically instead of
  alphabetically (v20 beats v9 again).


## v2.0.0 — A local agent platform (2026-07-26)

v1.9 made the case that on a small local model the intelligence has to live in
the tools. 2.0 opens the platform: **bring your own tools, your own procedures,
your own memory — and it still fits a 16K model.** Everything below runs
entirely on one machine; nothing leaves it.

### MCP: connect any tool server

- **Model Context Protocol client**, hand-written in Rust — stdio and
  Streamable HTTP transports, one in-flight call per server, hard timeouts so a
  wedged server can't wedge the agent. Add servers in **Settings → Code**: a
  command (stdio) or an `https://` URL (HTTP, optional bearer token).
- **A curated store** of version-pinned servers (GitHub, filesystem, memory,
  the reference server), each **live-certified** against Chaty's own client —
  the badge is a passing probe, not a promise. One click to add; entries that
  need a directory or token ask inline.
- **Lean by design for small models.** Community MCP schemas run to thousands
  of tokens; Chaty synthesizes a one-line doc per tool and holds the full
  schema back until it's needed. A server bringing more than the core-tier
  limit collapses into a single index line, so the prompt stays flat no matter
  how many tools you connect.
- **Safe by default.** Every MCP result is treated as untrusted content
  (injection-defended), and every call needs your approval unless you mark the
  server trusted. Proven on **ChatyMCP-Bench** — the agent drives real servers
  (filesystem / knowledge-graph memory / reference) end to end, graded on
  server state.

### Skills: procedural knowledge as files

- **`SKILL.md` files** — a page of steps the model loads only when it's
  relevant. One index line per skill rides in the prompt; the body loads on
  demand via `use_skill`. Put them in `~/.chaty/skills/` (global) or
  `<project>/.chaty/skills/` (project, which shadows global).
- Three official skills ship enabled (verify-before-push, debug-by-mechanism,
  investigate-first), each toggleable in **Settings → Code**.
- Measured on quick15: skills don't raise the ceiling much, but on tasks both
  sides solve the skilled agent wandered far less (roughly half the steps).

### Memory: facts that outlive the session

- **`remember` writes non-obvious findings** to `<workspace>/.chaty/memory/` —
  plain markdown you can read and edit, that never leaves the machine. A capped
  index rides in the prompt; the model reads a fact only when a line looks
  relevant. On by default; toggle in **Settings → Code**. The value scales
  with how expensive a fact is to re-derive — a large codebase, or a gotcha
  learned the hard way — so it earns its keep on real projects more than on
  toy ones.

### Under the hood

- **One tool registry** — natives, MCP tools, and skills all register through a
  single source of truth, with permission classes and a context budget. The
  system prompt is byte-for-byte unchanged for anyone using none of the above.
- **Linux** joins macOS and Windows: an AppImage now ships on every release.
- A round of reinvented-wheel cleanup (one size formatter, one toggle style,
  one HTTP client factory, one bilingual macro) and several real bugs found by
  the benchmarks along the way — a timed-out shell command no longer leaks a
  runaway process, and the MLX sidecar always loads its Metal bundle.

## v1.9.1 — Browser tools for every model (2026-07-24)

A small release with one big unlock and a set of browser-agent fixes, all
proven on ChatyWeb-Bench — a new oracle-validated, 23-task local web-agent
benchmark that ships in `bench/web/` (19/23 → 22/23 across the fixes below).

### The browser is no longer vision-only

- **Text-only models can now drive the browser in Code mode.** Models
  without a vision encoder get the browser suite minus the two screenshot
  tools; `browser_read`'s rich digest (visible text + interactive elements +
  current input values) serves as the model's eyes. A text-only 35B-A3B
  (MoE) resolves 22/23 ChatyWeb-Bench tasks in this mode.
- If such a model still hallucinates a screenshot call, it gets a text
  redirect instead of an image its engine can't embed (previously a latent
  error path).

### Browser agent, text-first ergonomics

- **Glyph-only buttons are clickable by name.** Repeated ▶ / ✕ / ◀ controls
  used to be indistinguishable in the page digest; they now surface their
  `aria-label`, and click-by-text matches that label too — the board-style
  "move card / delete card" tasks went from unsolvable to solved.
- **Clicking a `<select>` redirects usefully** — instead of a silent no-op
  click, the agent is told to choose with `browser_type` and the option's
  visible label.
- **Legitimate repeat clicks aren't "loops" anymore.** Pagination
  (Next × 3), add-to-cart × 2, and wizard steps repeat the same call on a
  changed page; the repeat breaker now allows identical browser clicks/types
  after a *successful* one (repeats after an error still intercept).
- **Single-language browser output.** The browser tool results and page
  digests now follow the session language — the one model-visible surface
  that had missed the v1.8.5 single-language pass.

### Windowing (macOS)

- **Closing Chaty from fullscreen no longer leaves a black screen.** The close
  button hides Chaty to the tray, but a fullscreen window lives in its own
  Space — hiding just the window left that Space up with nothing in it. Chaty
  now hides the whole app instead, exactly as ⌘H does: one motion out of the
  Space, no windowed frame flashing on the way, and reopening from the tray or
  Dock slides back in **still fullscreen**. Quitting from fullscreen also asks
  to leave it first, so the Space is never stranded.

### Design Canvas

- **The preview's scrollbar matches the page.** With scrollbars set to
  always-show (or a mouse plugged in), the srcdoc frame drew a bright white
  track that glared beside the dark pages models like to build — WebKit only
  paints a dark scrollbar when the document declares a `color-scheme`. The
  preview now infers one from what the page actually renders (background
  brightness, or the text colour when the background is a gradient or image)
  and lets the engine draw its own native scrollbar; a page that declares its
  own `color-scheme` is left untouched. Measured on the failing case: track
  rgb(250,250,250) → rgb(44,44,44), light pages unchanged.

### The browser waits for the page

Found by driving this release by hand on a 4B text-only model:

- **Async confirmations are no longer invisible.** Three separate reasons a
  submitted form looked like it had failed, all fixed: a click now waits for
  the page to finish reacting (in-flight fetch/XHR plus a DOM-quiet period,
  not just `readyState`); the change watcher notices **attribute** reveals
  (`style.display = "block"` on a banner that was already in the DOM changes
  no text nodes); and when the page text is truncated, the result adds the
  text of **the region around the element just used** — on a long page the
  confirmation sits far below a top-anchored window, which is why the agent
  kept resubmitting a real site's contact form. The wait also surfaces async
  validation after typing.
- **A submit blocked by native validation says so.** Clicking submit on a form
  with an empty `required` field fires no handler, no request, and changes
  nothing on screen — the agent had no way to know why. The click result now
  names the blocking fields and their validation messages. Scoped to the form
  the agent actually used, and judged on validity *before* the click (a
  successful submit that calls `form.reset()` must not look "blocked").
- **Repeating a click is allowed only while the page keeps changing.** The
  stateful-UI allowance (pagination "Next" × 3) now requires the previous
  identical click to have *changed* something; on an unchanged page the agent
  is stopped with "this may have already worked — read the page before
  clicking again." Pagination still works; duplicate submits don't.
- **Toggling Settings → Code → hidden browser restarts the browser**, instead
  of applying only to the next launch (mid-session switches looked ignored).

### Benchmarks

- **ChatyWeb-Bench** (`bench/web/`): six deterministic single-file fixture
  apps, a zero-dependency state server, 23 tasks graded on server state or
  final answers, and per-task oracles replayed through the real tool chain —
  fixtures and graders prove themselves with no model involved.
- The coder benchmark story grew a field: same model, same grading —
  Chaty 15/45 vs qwen-code 12/45, pi 10/45, opencode 7/45, bare bash 6/45.
  Full methodology and fairness notes in docs/BENCHMARKS.md.

## v1.9.0 — The agent proves itself (2026-07-22)

A reliability release built the hard way: every agent change gated by A/B runs
on the real 35B-A3B (MoE) bench model, full-suite reruns on a repaired
harness, and one honest negative result. **v1.9 resolves 15/45 on the
SWE-bench Verified subset vs 12/45 for v1.8.4** — same model, same harness,
fewer steps (median 24 vs 29). Details and disclosures: docs/BENCHMARKS.md.

### Coding agent: recovery and self-awareness

- **Format slips can't spiral anymore.** A tool call missing a required argument is corrected with a filled-in example and retried without ever entering the conversation — small no-think models used to imitate their own empty-argument calls into a dead loop. Repeats of a just-errored call get "fix the arguments" advice instead of a generic lecture; missing-arg errors are single-language with a copyable example.
- **Post-edit diagnostics.** Every edit/write confirmation now catches the bug class that compiles fine: a flat-scope AST scan flags possibly-undefined Python names (typos) as a soft note, and syntax-gate failures attach the offending region with line numbers — no re-read needed to locate the error.
- **A progress ledger survives compaction.** The first time context compaction kicks in, the files already edited are pinned into the transcript, so the model stops redoing work it can no longer see.
- **Your project rules, whoever they were written for.** The project guide now also reads `.cursorrules`, `.github/copilot-instructions.md`, and `.cursor/rules/*.mdc`.
- **Experimental: anchor-based line editing** (`edit_lines`, hashline-style `LINE:HASH` anchors with shift recovery). Off by default: our A/B showed the 3B-active bench model reads worse with anchor prefixes — kept for bigger models, documented honestly.

### Design Canvas

- **Generation is interruptible** — Send becomes Stop while an iteration streams; stopping discards the partial quietly.
- **Hand-editing keeps syntax colors** (highlighted backdrop under a transparent editor, scroll-synced, both themes).
- **The live scan respects you**: wheel/touch breaks follow so you can inspect mid-generation, a pill resumes it, long documents render windowed instead of rebuilding every row per tick, and version switching locks during generation (it would diff against the wrong base).
- **HTML edit mode setting** — *Patch* (search/replace, fast) or *Rewrite* (the model streams the full document and Chaty computes the live diff). **Rewrite is the reliable choice for smaller models.**

### Benchmarks & harness

- Fixed two harness bugs that shaped the v1.8.5 published numbers: step counts were double-counted, and "Continue" turns after the step limit carried no history (the task itself vanished). Old numbers stay published as artifacts of that harness; the new comparison reruns **both** versions on the fixed harness.
- Bench tooling grew per-task transcripts, language/anchor switches, and watchdog patterns — all documented in the repo.

## v1.8.5 — The canvas opens up, the agent slims down (2026-07-18)

The Design Canvas stops being a black box, and the coding agent gets a deep
efficiency pass built for small local models. Plus a first benchmarks page.

### Design Canvas, rebuilt in the open (#canvas)

- **Preview | code, side by side.** Every canvas now shows the actual source next to the live preview — syntax-highlighted, following your code palette in light and dark. All three columns drag-resize (double-click resets), and a fullscreen toggle (animated, traffic-light-aware, window still draggable) takes the studio edge-to-edge.
- **Element ↔ code correspondence.** Inspect mode links the panes both ways: hover or click an element in the preview and the code jumps to its line; click a code line and the element flashes in the page. **Clicking selects** (⌘/Ctrl multi-select) — chips above the composer name each element, and your next instruction is scoped to exactly those elements.
- **Watch edits happen, Cursor-style.** While the model streams an iteration the code pane live-scans the document: the line being read pulses, deletions/additions grow token by token, and a full rewrite dims the not-yet-reached old code instead of pretending it was deleted. Every finished iteration lands on a **Changes** view — the same +N/−N red/green diff as Code mode — so version-to-version deltas are never a mystery.
- **Hand-edit the source.** An **Edit** button opens the code in place; saving lands as a "Manual edit" version and shows your own change as a diff.
- **Canvas sessions survive.** Closing the studio no longer wipes iterations — every reply keeps its own version history across close/reopen; an explicit **Reset canvas** (with the standard confirm) drops back to v1.
- **A real console + browser-honest pages.** A Console tab mirrors the page's logs, warnings and errors (count badge included), and a compatibility layer fixes the class of "works in my browser, errors in the canvas" bugs — history API routing, cookies and clipboard now behave inside the sandboxed preview. Plus a one-click page reload that re-runs scripts from scratch.

### The agent got cheaper to run

- **The system prompt slimmed by a third to a half.** Tool docs are one line of purpose + args each (loop-enforced contracts kept verbatim), and English sessions get real English docs instead of Chinese ones: 5,292→3,545 chars (zh), 8,801→4,432 (zh + vision), 9,873→6,073 bytes (en). The prompt re-prefills every agent step, so this is a per-step saving on slow local prefill.
- **Guidance moved to just-in-time.** The browser workflow guide and edit-failure recovery now ride into the conversation only when a browser tool first runs or an edit first fails — not on every step of every task.
- **Tool output speaks ONE language.** Results and errors used to carry Chinese and English side by side; they now render in the session language only (~80 strings converted, contract markers untouched).
- **Compaction that remembers what it removed.** Elided tool results carry a digest — file + range for reads, command head + exit code for bash, the query for searches — so the model stops re-reading files it already read; trimmed history leaves a bullet summary of the dropped turns.
- **Read-only commands skip the approval dialog** (Settings → Code, default on): `ls`, `grep`, `git log` and friends run immediately; anything that writes, deletes, or is uncertain still asks. Fail-closed by design — redirection, substitution, and unknown commands always fall through to the dialog.

### Chat polish

- **Long code blocks fold** to a header with a first-lines preview (Settings → Chat, default on); while streaming they show a focus window pinned to the newest lines, think-panel style, and clicking expands at any moment.
- **Light-theme code, properly.** GitHub and Atom One palettes switch to their light siblings under light app themes; inline code chips and table headers — invisible white-on-white before — now follow the appearance. Code blocks carry a language tag and tab-size 4.
- **Reading ergonomics.** A floating jump-to-latest pill appears when you scroll up mid-stream (and no longer haunts empty conversations); user messages get a hover copy button, and pasted walls of text clamp to a preview with "show all".

### Benchmarks, published

- First numbers in the repo — same local model (Qwen3.5-35B-A3B MoE, ~3B active) on all rows: **SWE-bench Verified 45-task macOS subset 9/45 with the full Coder loop vs 6/45 bare-bash ablation** (django slice: 7/24 vs 2/24), Terminal-Bench core 15/77. Methodology and honest-comparison notes in `docs/BENCHMARKS.md`.

### Fixed

- **Quitting no longer leaks the MLX model.** The exit path skips destructors (a ggml teardown workaround), which orphaned the MLX sidecar — every quit with an MLX model loaded left a process holding the whole model in unified memory, silently stacking up across sessions until the machine choked. Sidecars are now reaped explicitly on exit.
- The dev-only double model load at startup (two 35B sidecars racing for RAM) is gated off.
- `tauri dev` runs again on a fresh clone (`default-run` was ambiguous since the bench tool server joined the crate).

## v1.8.4 — Scroll free while it streams (2026-07-17)

The streaming-scroll fix (thanks @sprite5, #4), plus benchmark and CI groundwork from this cycle.

### Scroll up any time while the model is streaming (#4)

- **Scrolling up during a streaming reply now sticks immediately.** Auto-follow used to be a distance check — within ~140px of the bottom every new token re-pinned the view, and on a fast stream you couldn't escape the threshold before the next token dragged you back: the scrollbar only moved with the stream, and on a touchpad it felt impossible to leave the bottom at all. Chat now treats following as an *intent*, the same model Code mode has shipped since v1.5.0: any upward wheel or touchpad motion releases auto-follow instantly and the view stays exactly where you put it; dragging the scrollbar away from the bottom releases it too, and parking back at the bottom re-arms it. Sending a message or switching conversations still jumps to the bottom as always.

### Under the hood

- **ChatyCoder-Bench** — a headless harness (`chaty-headless`) that drives the real Code-mode agent loop against SWE-bench-style task sets: gold-validated tasks, per-repo dependency quirks codified, heredoc-safe wiring with per-command timeout recovery, and temp workspaces cleaned up after grading.
- **CI catches more before a release**: the frontend now really builds in CI, clippy runs as a correctness gate (in release profile so native deps link), and Windows gets a compile check.
- Scaffold leftovers swept out — the app page carries Chaty's own favicon and title instead of the Vite/Tauri defaults.

## v1.8.3 — The models folder tells the truth, HF from anywhere (2026-07-17)

Two community-reported fixes (thanks @sprite5) plus a packaging root-fix.

### The models folder finally tells the truth (#1)

- **"Open models folder" opens the folder your models are actually in.** Several roots are scanned for models but the menu always opened the app-data one — for users upgrading from an older install (models next to the exe) that folder is empty, which read as "my models are gone". The menu now opens the first root that really contains models, falling back to the download target only when none does.
- **Models dropped in mid-session appear without a restart.** Loose `.gguf` files used to be organized into the folder layout only at startup — drop one in while Chaty runs and it stayed invisible until a relaunch. The picker now organizes on every open: drop the file, reopen the model picker, it's there.
- A small toast after "Open models folder" explains the drop-in flow — the original report read the button as a file picker.

### HuggingFace endpoint setting (#2)

- **Settings → Model → HuggingFace endpoint: Official / hf-mirror.com / custom URL.** Model search, quantization lists, READMEs, downloads (GGUF and MLX), and the knowledge-base embedding model all follow the chosen endpoint — for networks where huggingface.co is unreachable (mainland China: pick hf-mirror.com).
- Mirrors don't speak the xet fallback protocol (the official-CDN-block workaround), so on a mirror a rejected file now says exactly that — switch back to Official — instead of a cryptic HTTP error.

### Windows-only bug sweep

- **No more flashing console windows.** Every console child a GUI app spawns on Windows pops a black window without `CREATE_NO_WINDOW` — opening a folder or link, every Code-mode command, every post-edit syntax check, and killing background jobs/the agent browser all flashed one. All spawn sites are now silent.
- **Links with query strings open whole.** "Open externally" went through `cmd /C start`, whose parser splits an unquoted URL at `&` — links died at their first query parameter. URLs now go through `rundll32 FileProtocolHandler` and files/folders through `explorer` (both console-free; verified with a local listener that the full query string reaches the browser — explorer alone silently drops it).
- **Code mode speaks the right shell.** The agent's instructions described a POSIX shell, but Windows executes commands via `cmd.exe` — models wrote `ls`/`cat`/`$VAR` and watched them fail. On Windows the prompt now says to use Windows commands (`dir`, `type`, `findstr`) or cross-platform tools (git, npm, python), and `%VAR%` syntax.
- **Chinese-locale command output is readable.** Windows consoles emit GBK, not UTF-8 — `dir` listings and error messages reached the agent as mojibake. Output that isn't valid UTF-8 is now decoded as GBK.
- **Python syntax checks work with real Windows Pythons.** The post-edit checker invoked `python3`, which official Windows installers don't create — and the Microsoft-Store stub *named* python3 exits with an error, flagging every `.py` edit as a syntax failure. The checker now prefers `python` and ignores the store stub.
- **Per-user Chrome installs are found.** The agent-browser looked only in `Program Files`; Chrome's default per-user location (`%LOCALAPPDATA%`) — the usual non-admin install — plus 64-bit Edge and Brave are now on the candidate list.
- **Failed commands no longer wear a green check.** A Code-mode command that ran but exited non-zero (e.g. `ls` on stock Windows) showed the same ✓ as a success — the failure hid in a small exit badge, so broken commands read as working. Non-zero exits now show a red ✗ on the step card.
- **The `list_dir` step card no longer masquerades as `ls`.** Its summary label was literally "ls <path>" — on Windows that read as a shell `ls` succeeding where cmd.exe has no such command, and sent our own debugging down a phantom-bug hole. It now says `list <path>`.
- **Malformed tool calls show as errors.** A hallucinated tool name from a small model (e.g. `{"name":"tool"}`) returned a polite "unknown tool" note with a green check; it's now a red-✗ error step, and the model is pointed at the tool list.

### Packaging

- **`vulkan-1.dll` ships in the Windows installer.** Machines without a GPU driver (clean VMs — winget validation among them) lack the system Vulkan loader and the app failed to launch. The runtime loader now sits next to the exe as a fallback; on normal machines the driver's own loader still wins.

## v1.8.2 — Smart tools: the agent's tools do the thinking (2026-07-16)

Small local models shouldn't burn steps on planning grunt work — this release moves that intelligence **into the tools**. Verified end to end with a real 8B model: locate → fix → validate a bug in a multi-file project in 18 seconds.

### The toolbox got smarter

- **`understand_repo`** — one call returns the whole workspace orientation: README lede, manifests (name + scripts), a two-level tree, language census, and entry-point candidates. The agent's first move in an unfamiliar project, replacing a chain of directory listings.
- **`search_code` now ranks files, not chunks.** Ask "where is email validation handled" and get a relevance-ranked file list (semantic score fused with filename matches and exact-phrase hits), each file carrying its matching definition lines and best snippet — the filtering the model used to fumble across grep rounds is done inside the tool.
- **`read_file` reads symbols.** Pass `symbol: "refreshToken"` and get exactly that definition block plus every call site across the workspace — instead of paging through a 5000-line file. Unknown symbol? The error lists the definitions the file actually has.
- **Edits pass through a syntax gate.** After every write, cheap per-language checks run (JSON/TOML, Python, shell, JS); breaking a previously-parsable file warns loudly with a pointer to the checkpoint rewind.
- **`validate_change`** — after editing, one call finds the tests related to what changed (pytest / vitest / jest / cargo conventions), runs just that minimal set, and summarizes failures. No arguments needed: it knows what was touched this turn. Also fixes a real agent-speed hazard — Python's bytecode cache could serve stale code when an edit and its test run land in the same second.

### Documents, both surfaces

- **The Code agent reads documents.** `read_file` on a pdf / docx / xlsx / pptx extracts the text (same pipeline as chat attachments); scanned PDFs with no text layer get their pages OCR'd automatically, and embedded charts/photos are cached for `view_image` — no directory-grant friction.
- **The chat attachment picker accepts docx / xlsx / pptx.** The extractor always supported them; the picker's filter didn't — only drag-and-drop worked.

## v1.8.1 — Hotfix: oversized screenshots could kill the MLX engine (2026-07-14)

- **Huge screenshots can no longer crash the MLX engine.** A 2x full-page browser screenshot (15+ megapixels) fed to an MLX vision model — the Code agent's normal "look at the page" flow — could kill the inference sidecar mid-answer ("MLX engine exited unexpectedly"), or come back with an empty answer on models whose processor tolerated the size. Images now pass through the same 2-megapixel downscale as the GGUF engine before reaching the sidecar, with the downscaled copy cached so image reuse across turns still works. Verified end to end on the exact model and flow that crashed.
- **Healed community quants resize like stock models.** The processor config Chaty synthesizes for community VLM quants that ship without one now includes the official smart-resize band, so oversized inputs are constrained the same way as on official releases.
- **The model-load progress bar only moves forward.** Loading progress is estimated from memory growth, which dips mid-load (page eviction, GPU staging frees, out-of-memory back-off) — the bar visibly jumped backwards. A high-water mark on both engines plus a guard in the UI keeps it monotonic.
- **The Code agent knows when to change tack.** When the search backend degrades into irrelevant results, models used to rephrase the same query forever — now guidance plus a consecutive-search breaker (a reminder rides the 3rd/4th search, the 5th is intercepted) steer it to fetch a guessable URL directly or open the browser; verified end to end with a real model against a rigged always-irrelevant search backend. Same principle applied across the board: an unclear page digest → take a screenshot and look; the same approach failing twice → switch approach.
- **sudo passwords actually arrive.** The password dialog also appeared for background (`bash_bg`) sudo commands, whose sandboxed jobs can't receive stdin — the password was silently dropped and sudo reported a confusing "no password was provided". sudo is now foreground-only (the agent is told to re-issue the command with `bash`), and when a delivered password is *rejected*, the result now says exactly that instead of hiding behind sudo's misleading last line.

## v1.8.0 — Apple-Silicon native: MLX models (2026-07-13)

Chaty now runs **MLX models** — the Apple-Silicon-native format from mlx-community — side by side with GGUF, with the exact same feature surface. Plus a brand-new model store and a root fix for the wired-memory balloon.

### MLX, first-class

- **Folder models, fully wired in.** Drop an `mlx-community` model folder into `models/` (or download one in-app) and it loads like any GGUF: streaming, sampling controls, stop sequences, reasoning on/off per family (Qwen3's `enable_thinking`, Qwen3.5's prefilled think block, plain models unaffected), KV prefix reuse across turns, and the prompt-processing ring.
- **Vision included.** MLX vision models (the Qwen3.5+ and Qwen3-VL families) carry their vision tower in the weights — attach an image in chat, let the Code agent look at screenshots, caption knowledge-base imports, see Canvas pages. No separate encoder file to manage.
- **Vision that keeps up with Code mode.** Image prompts show the same prompt-processing **percentage ring** as text, and the image KV cache mirrors the GGUF engine: on models whose cache can rewind (Qwen3-VL), follow-up turns and agent tool loops reuse the cached image — screenshots aren't re-encoded every round. Positions are M-RoPE-exact end to end (a from-scratch decode loop threads the rope state through every token — this also fixed Qwen3-VL models answering with an instant EOS, and long multi-chunk prompts drifting off-position on Qwen3.5).
- **Memory safety by design.** MLX inference runs in an isolated sidecar process — ejecting the model kills it, so the memory *always* comes back (verified by a repeated load/eject e2e). Runs at full Metal speed via Apple's mlx-swift-lm.
- **Community quants included.** Some third-party VLM quants ship without their processor config files and would refuse to load — Chaty now heals the folder automatically (the missing preprocessing config is synthesized from the model's own `config.json`), so those models chat *and* see like any other.
- Windows builds politely decline MLX folders with a clear message; everything GGUF is unchanged.

### A real model store

- **Search & browse HuggingFace in-app** — by keyword or author, filtered by format (GGUF / MLX) and sorted by trending, downloads, likes or recency.
- **Models, not file lists.** Pick a quantization from a dropdown (`Q4_K_M · 7.15 GB`), see parameter/architecture/vision badges and the repo's README rendered right there, and get a "fits fully in memory" hint sized to your machine. Multi-part quants download and list correctly; vision models grab their encoder automatically.
- Pasting a repo link still works — Enter opens it directly. `chaty://` deep links now handle MLX repos too.

### Conversations stay in their lane

- **Cross-conversation isolation, guaranteed.** On hybrid-attention models (Qwen3.5 / 3.6, GGUF *and* MLX alike) the caches can't partially rewind and also misreport how much they hold — switching conversations could leave the previous one's KV in place, so the model literally saw two conversations at once (spiralling into confused, endless "thinking"). Both engines now keep their own exact ledger of what's in the cache and fall back to a full clear whenever a partial rewind isn't possible — regression-tested with cross-conversation canary prompts on hybrid, dense and standard models, both formats.
- **Deleting a coding session mid-run resets instantly.** The agent is stopped, any pending approval dialog is dismissed, queued messages are dropped, and the finished turn can no longer resurrect the file you just deleted.
- **Coding sessions get real titles.** After the first turn the model writes a concise session title (same as chat conversations, honouring the auto-title setting) instead of the sidebar echoing your raw first message.

### One way to load, no more freezes

- **"Load from folder" is the single local entry point** for both formats (one folder per model has been the canonical layout since vision landed) — the backend figures out what's inside.
- **Auto-load only reloads *your last* model** — it no longer picks the alphabetically-first folder, which could be a 32 GB giant on a 16 GB machine.
- **Wired-memory root fix:** ggml's Metal residency sets (enabled by newer build SDKs) pinned entire models into wired memory and could freeze the machine on big models. Chaty now disables them at startup on every build, so locally-built and CI binaries behave identically. Verified live with a 32B model: wired memory flat throughout load, chat and eject.

## v1.7.1 — Agentic browsing that finishes the job (2026-07-13)

A deep pass on Code-mode browser automation — driven by testing the local model against **real websites**, not just fixtures — plus embedded-image vision, prompt-injection defense, and a batch of quality-of-life fixes.

### Browser automation you can hand a task to

- **Reads pages as text, screenshots when it matters.** `browser_read` now returns the page's full visible text (dynamic rules, validation messages, results) plus the interactive elements *and their current values* — so the agent tracks state without a screenshot, and it saves the vision model for what actually needs eyes (rendering, layout, images, and confirming an answer before an irreversible submit). Read tasks fly; visual checks still happen where they count.
- **Real mouse clicks, on the right element.** Clicks are dispatched as genuine mouse events (so React-style widgets that ignore synthetic clicks respond), and when several elements share the same text — a nav "Login" link next to a form's "Login" button — the actionable control wins, so the form actually submits. After a click that navigates, the agent waits for the new page before deciding what's next, instead of re-clicking a stale one.
- **Do more per call.** `browser_click` and `browser_type` take a `steps` array to click a sequence or fill a whole form in one call — pick words in order for a Duolingo-style exercise, or fill six fields at once — instead of one call each. **Dropdowns** work too: `browser_type` with the option's text selects it.
- **Verified on real sites.** New end-to-end suites drive the 35B model through real pages (quotes.toscrape login / pagination / tag / search-form, Wikipedia, Hacker News) and local replicas (a long scrollable form, a progressive password game, a word-order sentence builder) — checking the *actual page state*, not the model's self-report.

### See inside documents

- **Embedded images are read, not skipped.** Charts, photos and screenshots *inside* PDFs, Word, Excel and PowerPoint files are now extracted and shown to a vision model — both as chat/Code attachments and when building the knowledge base (each figure gets a searchable description). Word/Excel/PowerPoint also get proper text extraction as chat attachments (previously docx/xlsx fell back to raw bytes), including per-slide text for decks.

### Trust & control

- **Prompt-injection defense.** Web pages, search results and file contents the agent reads are treated as data, never instructions: any control tokens they contain are neutralized (a page can't forge a tool call or break out of a result), and a firm rule tells the model to ignore embedded "commands."
- **Out-of-workspace access asks first.** When the coding agent needs a file outside your workspace it requests permission (once per directory, per session); granted folders show as removable chips in the header, and you can add one yourself.
- **`sudo` needs your OK — with a password field.** A privileged command pops a distinct high-risk dialog with a masked password box; the password is piped straight to `sudo` and never shown, logged, saved, or sent to the model, and the command runs outside the workspace sandbox only after you confirm.

### Comfort

- **A real progress ring.** The quiet moment before the first token — while a long prompt (or an image) is processed — shows a smooth circular **percentage** in Code mode, so you can tell working from stuck. Image turns are faster too: oversized screenshots are downscaled before the vision encoder, and already-seen images aren't re-processed.
- **Background downloads.** `web_download` returns immediately and streams in the background with a live progress badge; the agent keeps working and is told when it finishes.
- **New Code settings** (step temperature, auto-approve edits, run the browser hidden), a one-time prompt to tidy loose model files into the folder layout after updating, the Code agent now knows the current date/time, and the coding-session delete confirmation no longer says "conversation."

## v1.7.0 — Chaty can see (2026-07-12)

The big one: local **vision** models now reach every surface, and Code mode gains a **real browser** it can drive and see. Everything still runs on your machine, nothing leaves it.

### Vision, everywhere

- **Image understanding across the whole app.** Load a vision GGUF (with its `mmproj` encoder) and Chaty *sees* — attach an image in **Chat** and ask about it; in **Code** the agent has a `view_image` tool and reads screenshots; the **knowledge base** captions imported images (a real description alongside OCR text); **Canvas** shows the model the live rendered page. Text-only models keep the OCR path, so nothing regresses.
- **One folder per model.** Vision models keep their weights and `mmproj` encoder together in `models/<Name>/`, and Chaty pairs them automatically — in the downloader, in *"Set up for me"*, and for models you load from disk. Updating from an older version? A **one-time prompt** offers to tidy your existing loose `.gguf` files into this layout with a single click (files are only moved, never deleted).
- **No re-encoding on every turn.** A media cache keeps already-seen images in the KV cache, so a follow-up question doesn't re-process the picture — later turns stay fast.

### A browser the agent can drive

- **Full browser automation in Code mode.** The agent can open pages, click by visible text, fill forms by field label, scroll lazy-loaded pages, read the interactive-element list, check the JS console, run JavaScript, and take **full-page or viewport screenshots it actually looks at** — driving a real Chrome so you can watch it work. Logins persist in a dedicated profile, so a site you sign into once stays signed in.
- **See before it acts.** After any click or navigation the agent re-checks the page state before the next step instead of guessing, and it leads page research with a single full-page screenshot to locate what it needs — fewer, surer steps. Research still prefers fast `web_fetch`/`web_search`; the browser is for real interaction and visual verification.
- **Robust by construction.** If you close the browser window mid-task it transparently relaunches and continues; a repeated scroll counts as progress, not a stuck loop; and an `Organize`-grade multi-step suite (shop checkout, gated login, lazy-load feed, on-page lookup) is verified end-to-end against the real model, checking the actual page state rather than the model's word.

### Code mode, more comfortable

- **A progress ring for the quiet moment.** The pause before the first token — while a long prompt is being processed — now shows a circular **percentage** ring instead of a blank spinner, so you can tell processing from stalling.
- **New Code settings.** A **step temperature** slider (steadier vs. more creative), **auto-approve file edits** (checkpoints still cover rollback), and **run the browser hidden** (headless, no window) — all under Settings → Code, alongside the existing step limit, command timeout, allowlist and skills.
- **Attachments match Chat.** The Code composer now takes the same documents *and* images as chat — PDFs/Word/Excel/~90 formats extracted to text, images sent to vision models (or OCR'd for text-only ones) — and screenshot/`view_image` steps are clickable for a full-resolution preview you can save.

## v1.6.2 — Accurate diffs & whole-file reads (2026-07-10)

- **Code-mode diffs are now exact.** Edit previews were computed with a rough prefix/suffix heuristic and hard-capped at 60 lines — so the +N/−M badge silently under-counted big edits, scattered changes mislabeled untouched lines as changed, and large diffs were cut off. Chaty now runs a real line-level (LCS) diff: the +/− counts are exact over the whole change, only genuinely changed lines are marked, and the rendered hunk shows more with a clear "… N changed lines total" note when it's very long. The before/after snapshots are also read in full, so a big file's diff is no longer polluted by pagination text or truncated.
- **Long files read in one call.** The per-read budget now uses most of the model's real context window (leaving headroom for the system prompt and room to act), so files up to ~100 KB come back in a single `read_file` instead of paging — the agent stops re-reading the same file in pieces. Genuinely huge files still paginate with a followable offset.
- **New `search_files` tool.** A single literal-keyword search across both file **names** and file **contents** — "find anything to do with X" in one call, filling the gap between `glob` (name patterns) and `grep` (content regex). Pass `names_only` to search paths alone.
- **One edit tool.** `edit_file` and `multi_edit` were merged into a single `edit_file`: pass `old_string`/`new_string` for one change, or an `edits` array to apply several atomically — one fewer near-identical tool for the model to pick wrong. (`multi_edit` still works as an alias.)
- **Edits go through edit, not rewrite.** The agent used to sometimes reach for `write_file` to change an existing file — regenerating the whole thing to tweak a few lines, which risks dropping content it didn't retype. The prompt now scopes `write_file` to new files and true full rewrites, and a guardrail intercepts a small change delivered as a full rewrite of a sizable file, steering it to `edit_file` instead.

## v1.6.1 — Bilibili in-site & a think-loop gate (2026-07-10)

- **Bilibili** joins the in-site search family: `web_search` with `site="bilibili.com"` returns structured videos (title / UP / duration / views), and fetching any `bilibili.com/video/BV…` link returns the video's public metadata and description — all through Bilibili's own key-less public API, no cookie or login. Weibo / Xiaohongshu / X keep the search-engine snapshot fallback, since their public read endpoints are now login-walled and Chaty won't circumvent authentication.
- **Think-loop gate (Code mode)** — small models sometimes get stuck reasoning forever, never emitting a tool call or an answer. Chaty now cuts a runaway mid-stream once reasoning runs long past a budget with no output (or falls into degenerate repetition), then recovers by forcing reasoning **off** for one step, sampling hotter, and demanding a concrete action — instead of burning the whole token budget or returning a blank reply. A persistent loop pauses cleanly with a **Continue** button rather than spinning to the step limit.
- **Web search, hardened for agents** — the search chain was reworked so it stays alive under heavy, repeated use. A per-provider **circuit breaker** sits a source out for a while the moment it blocks us (so rapid-fire searches stop re-hitting a dead engine), an in-memory **cache** serves repeat queries instantly (agents loop over the same terms constantly), results are **validated** so a challenge/consent page can't short-circuit the chain with junk, and the providers were reordered to the ones currently answering (DuckDuckGo first; Brave, which now hard-blocks, demoted). Net effect: real results instead of the noisy last-resort fallback, and no more collapse when the agent searches in a tight loop.

## v1.6.0 — The agent levels up (2026-07-10)

Code mode grew in two directions at once: a no-blind-spots web research layer, and a set of editing power tools that make the agent faster and far harder to derail. All key-less, talking to sites directly, nothing routed through third-party services.

### Sharper coding

- **`multi_edit`** — several exact-match edits to one file in a single atomic call: every edit is validated (later ones against the result of earlier ones) and the file is written only when all of them land — a failure changes nothing. Multi-site changes that used to burn five steps now take one.
- **"Did you mean" edits** — when an exact-match edit misses, the error now shows the most similar line in the file with numbered context, so the next attempt copies the real text instead of re-reading the whole file. Successful edits echo the modified neighborhood back for free verification.
- **`outline`** — the definition lines of a file (functions/classes/structs/… with line numbers) across Rust/TS/JS/Python/Go and friends, so the agent grasps a big file's structure without reading it whole, then jumps straight to the right region with a ranged read.
- **Failures stay visible** — long command output used to be tail-chopped exactly where the panic/test summary lives; bash results now keep the head *and* the tail, eliding the middle instead.

### Everywhere online

- **In-site search** — `web_search` gained a `site` parameter: **GitHub** returns structured repositories (stars/language), issues/PRs, *and code matches* (via Sourcegraph's public index, since GitHub's own code search requires auth); **Reddit** searches posts through its still-open RSS endpoints (scope to a subreddit with `reddit.com/r/xxx`); **YouTube** returns structured videos (title/length/channel/views); **any other domain** — docs sites, Stack Overflow, **x.com** — is searched via a `site:` query over the multi-engine chain (for X, the engines' snapshot index is the only key-less view that exists).
- **Video understanding** — fetch any YouTube link and the agent gets the video's metadata plus its **full caption transcript** with periodic timestamps (auto-generated captions included, any language; manual tracks preferred, Chinese/English first). Search YouTube in-site, pick a video, and the agent can reason over what is actually *said* in it — no API key, no external transcription service.
- **Fetch anything** — `web_fetch` is now content-type aware: articles become clean Markdown (Readability extraction + HTML→MD), code/JSON/config files pass through as source, **GitHub file pages auto-rewrite to the raw file**, Reddit posts return the thread with comments, PDFs are text-extracted, and binaries report their metadata. `raw=true` returns the page's HTML source.
- **Walk into sub-pages** — every fetched page returns its harvested links (same-host first) and image URLs, so the agent can navigate a docs site or repository page by page.
- **`web_download`** — a new tool that saves any URL (images, archives, assets) into the workspace: sandboxed by the same path resolver as every write, approval-gated, and journaled so rewind removes downloaded files too.
- **Proven against the live internet** — 8 real-network integration tests (GitHub/Reddit/X search, article extraction, raw source, blob rewrite, binary metadata) plus a real-model end-to-end run where the agent researched an obscure Rust crate it couldn't know the URL of: searched GitHub, found the right repo, wrote up its findings, and downloaded an image from the page — all verified against live data.

## v1.5.0 — The design release (2026-07-10)

A full production-level visual overhaul — every surface, both themes, zero feature regressions.

- **New design system** — the entire UI was rebuilt on a single token system: a warm charcoal dark theme and a paper-white light theme, a recalibrated juniper accent, four fixed elevation levels, a unified radius/motion scale, and one icon language (every text-glyph button replaced with stroke icons). Consistent buttons, close buttons, focus rings, and semantic colours everywhere.
- **Four palettes** — Settings → General now offers two dark schemes (**Warm charcoal** / **Cool charcoal**, the pre-1.5 look) and two light schemes (**Paper** / **Cream**, a softer low-glare tone). Following the system theme picks your chosen scheme for each appearance; switching cross-fades instead of snapping.
- **Reading typography** — answers, suggestion cards, the greeting, and About share a reading serif (Source Serif 4) for Latin text while Chinese stays in the system sans; code and UI chrome keep their own faces.
- **Code highlighting, your pick** — four switchable palettes for chat code blocks (GitHub, Atom One, Monokai, Nord); the block canvas follows the palette, which also fixes code readability in the light themes.
- **Settings, enriched** — LM-Studio-style layout with a fixed header per category and much more control: UI scale, send shortcut (Enter or ⌘/Ctrl+Enter, wired into both composers), reduce motion, answer text size, auto-titling, auto-load last model, a voice preview button, and a **Data dashboard** with live statistics tiles (conversations, messages, Code sessions, models with total size, KB documents/chunks, database size) plus one-click clear for chats and the knowledge base.
- **Native UI zoom** — interface scaling now uses the webview's real page zoom instead of CSS zoom, so 90–120 % scales cleanly with no white edges or overflowing panels.
- **Micro-motion** — one motion language across the app: segmented controls pop to their new selection, toggles overshoot playfully, settings categories cascade in, messages fade-rise on load, each Code-mode step card enters as the agent works, and menus/modals share the same enter/exit curves. Everything respects Reduce motion (in-app or OS-level).
- **Code mode scrolling, unpinned** — while the agent streams, scrolling up now releases the auto-follow instantly (no more being dragged back to the bottom); returning to the bottom re-engages it, and opening a session lands on the latest progress.
- **Fixes** — the model chip lost its `.gguf` suffix and redundant engine badge (now in Model info); the download dialog is properly centered; scrollbars follow the theme; a font-stack bug that rendered UI text in Times on macOS is gone.

## v1.4.0 — Code mode: rewind, trust controls & a smarter loop (2026-07-09)

- **Checkpoints & rewind** — every turn journals the original state of each file the agent touches. Hover any of your messages and hit **↩** to rewind: edited files are restored, created files removed, later messages dropped, and your message lands back in the composer to refine and re-send. (bash side effects aren't journaled — same trade-off as the majors.)
- **Fine-grained permissions** — the approval dialog gains **"Always allow …"**: a two-word command prefix (`npm test`, `cargo build`) or all file edits, remembered for the session. A permanent **command allowlist** lives in Settings → Code. Priority: Bypass → allowlist → session grants → ask.
- **Project memory** — `AGENTS.md` / `PROJECT.md` / `CLAUDE.md` from the workspace is auto-injected into the agent's system prompt each turn, so `/init` pays off on every future task and your conventions are always followed.
- **`search_code`** — ranked, meaning-aware code search ("where is login handled?") over the workspace: BM25 with camelCase/snake_case splitting, line-window chunks, per-file result caps. **`search_docs`** lets the agent consult your knowledge base (requirements PDFs, design notes) while coding — fully offline.
- **Whole files in one read** — the read budget now scales with the model's actual context window instead of a tiny fixed cap, so a 1,500-line source file is a single `read` call; only files that genuinely exceed the window page, with a footer stating the exact next offset. Pathological single-line files (minified JS) are truncated safely.
- **Loop breaker** — a model repeating the exact same call is intercepted (not executed) with a corrective hint and one hotter-sampled step to escape the pattern; a third repeat pauses cleanly with a Continue button. Lone `cd` commands are caught with an explanation (there is no persistent cwd), and the prompt now teaches path-based navigation.
- **Message queue** — type while the agent works: Enter queues your messages (removable chips) and they auto-run in order after the turn.
- **Background-jobs badge** — running background commands (dev servers) show in the header with one-click **kill all**, so nothing the agent started is ever orphaned invisibly.
- **Polish** — reasoning panel finishes as a clean "Reasoned" (no emoji); write/edit steps have distinct icons; a copy button on the final answer; the sampling **Reset** moved from Data into Sampling and now resets only sampling parameters (theme, skills, and GPU settings are no longer wiped).

## v1.3.1 — Code mode: background commands, web access & fixes (2026-07-09)

- **Background commands** — the agent can now start long-running commands (dev servers, big builds) in the background: it gets an id back immediately and keeps working on other steps, can check progress or stop the job, and is **told automatically the moment a job finishes** (exit code + output tail, shown as a step card). Background jobs are cleaned up when you switch workspaces.
- **Web access for the agent** — new `web_search` / `web_fetch` tools reuse the chat's key-less multi-provider search chain, so the agent can look up unfamiliar errors and library docs instead of guessing.
- **Fixed: `npm` / `node` "command not found"** — the agent shell now includes the common tool locations (Homebrew, cargo, nvm, bun, …) that Finder-launched apps don't inherit, so project tooling just works.
- **Fixed: thinking across model families** — Code mode now uses the same per-model reasoning control as chat (Qwen3's `/no_think` soft switch, the think flag for Qwen3.5+, Gemma 4's channel-marker normalization), so switching models no longer breaks the reasoning panel.
- **Fixed: Bypass mid-run** — flipping Bypass (or pressing `Shift+Tab`) while a task is running now takes effect immediately, releasing any approval dialog that was already waiting.
- The agent is now explicitly guided to run servers in the background (never through the blocking shell) and to verify unfamiliar errors on the web.

## v1.3.0 — Code mode: a local coding agent (2026-07-08)

- **Code mode** — a new top-level **Chat | Code** switch turns Chaty into an agentic coding tool that runs entirely on your local model. Point it at a folder, describe a task, and the agent explores, edits, and verifies the project by itself: reading and writing files, exact-string edits, glob/grep search, and shell commands — every step shown live as it happens.
- **Sandboxed & confined** — all file access is locked to the workspace folder you picked (path traversal and symlink escapes are rejected), and on macOS shell commands run inside a Seatbelt sandbox that can only write within the workspace.
- **Approve or bypass** — file changes and commands ask for permission first, with a real diff/content preview in the approval dialog (`Enter` allows, `Esc` denies); flip on **Bypass** to let the agent run autonomously.
- **Task plan** — for non-trivial tasks the agent lays out a live todo checklist and keeps it updated as it progresses (with a done-count), so you always know where it is.
- **It asks *you*** — when a decision is genuinely yours (naming, language, approach), the agent raises a choice dialog: pick with a click or number key, or type a custom answer.
- **Visible reasoning, adjustable depth** — thinking streams into a collapsible panel per step, and an **Off / Normal / Deep** switch controls how much the model reasons before each action.
- **Skills** — six built-in task templates (`/init`, `/review`, `/test`, `/fix`, `/explain`, `/commit`), each toggleable in Settings → Code, plus your own custom skills invoked the same way — alongside built-in slash commands (`/clear`, `/think`, `/bypass`, `/help`).
- **@-mention files** — type `@` in the composer to fuzzy-pick any workspace file and drop its path into the task.
- **One-click continue** — when a turn pauses at the step limit, a **Continue** button resumes from the actual progress (the agent remembers which tools it already ran); `Shift+Tab` toggles auto-approve, mirroring Claude Code.
- **Context under control** — a live context-usage ring, real-time token count and speed, and automatic compaction: older tool results and conversation are elided as the window fills, marked by a small "context auto-compacted" chip.
- **Persistent sessions** — Code conversations (including plans, steps, and diffs) are saved to the local database with their workspace, separate from your chats.
- **Tolerant of imperfect models** — argument aliases (`file_path`, `filename`, `old_str`, …), malformed-tool-call retries, and clear self-correction hints mean smaller models recover in one step instead of stalling.
- **Settings, rebuilt** — settings now open as a floating window with categories (General / Chat / Sampling / Model / Code / Voice / Data / About), including new Code options (max steps per turn, command timeout, skills) and an About page with the logo, version, and an update check.

## v1.2.0 — Knowledge base, leveled up (2026-06-30)

- **Import a folder** — alongside picking individual files, you can now choose a folder and Chaty ingests every supported file inside it *and its subfolders*. Hidden files and symlinks are skipped, unreadable/empty files are silently passed over; for large folders it asks for confirmation first and shows per-file progress (3/20). Files keep their **path relative to the folder** (e.g. `myproject/src/lib/ipc.ts`), so the knowledge base — and the model — can see the project's structure, not just bare file names.
- **Per-file citations** — when a knowledge-base answer draws several passages from the same document, you now see *one* citation for that file instead of one per chunk (e.g. `report.pdf` rather than `report.pdf · §3`, `report.pdf · §5`).
- **One-click knowledge-base report** — a new “Generate report” action immediately writes a cited overview of your whole knowledge base (NotebookLM-style — no topic to type). It reads your *local documents only* (fully offline), grounds on per-file content plus the folder structure, cites one reference per file, and exports to PDF or Markdown.
- **Tidier knowledge-base actions** — the footer buttons (Add documents / Import folder / Generate report / Generate podcast) are now a clean 2×2 grid instead of an overflowing row. A **Clear all** action empties the whole knowledge base in one step.
- **KB report wording** — the report view no longer borrows Deep Research's web-search labels (no “Searching the web…”, no “0 searches” counter); it shows the document count and knowledge-base-appropriate status instead.
- **Many more knowledge-base file types** — added **.docx** (Word) and **.xlsx** (Excel, read as tab-separated rows) plus a broad set of text/code/markup/config formats: `js/ts/jsx/tsx`, `css/scss/less`, `py/rs/go/java/c/cpp/cs/rb/php/swift/kt/scala/sql/sh`, `vue/svelte`, `xml/yaml/toml/ini`, `tex/rst/mdx`, and more — on top of the existing PDF, text/markdown/HTML/CSV/JSON and images (OCR).
- **Fixed: knowledge base pinned a large chunk of memory (macOS)** — the embedding model (bge-m3, ~730 MB) was offloaded to the GPU, which on macOS left it stuck in *wired* memory that never came back, even after ejecting the chat model. It now runs on the CPU on macOS (no wired memory), and a full **Eject** frees it as well. Other platforms are unaffected.
- **Fixed: confirmation dialogs opened from a panel** (e.g. *Clear all*) could appear *behind* that panel and be unclickable — they now always sit on top.

## v1.1.2 — Smoother streaming + polish (2026-06-27)

- **Much smoother streaming** — a reply no longer re-renders the whole conversation on every token: messages are memoized so only the one being written updates, and those updates are coalesced to one render per frame. Long answers — and typing while a long conversation is on screen — no longer stutter.
- **Resizable sidebar** — drag the conversation sidebar's right edge to set its width (double-click the handle to reset); the width is remembered between launches.
- **Native dropdowns** — the in-app option menus (Deep Research depth, voice picker) now use Chaty's own themed dropdown instead of the OS-native `<select>`, so they match the app on every platform and in both themes.
- **Cleaner light theme** — removed the gray drop-shadow halo under menus and popovers in light mode; they now read as elevated via crisp borders.
- **Small polish** — the model menu's refresh button is larger and easier to hit, and the composer's **＋** button now spins as its menu opens and closes.
- **Fixed: deleting the conversation you're viewing now clears the chat area** even mid-reply (it previously left the old messages on screen until you clicked “New chat”).
- **Fixed: Deep Research reports could show the title twice** when opened to print (the topic was prepended even when the report already started with its own heading).
- **Canvas pages** opened in the browser now go to their own folder instead of the Deep Research `reports` folder.

## v1.1.1 — Links open in your browser (2026-06-26)

- **Fixed a serious bug**: clicking a link in a model's reply (or anywhere — Deep Research reports, the knowledge base, etc.) navigated the in-app window to that page and left the app stuck/unusable. Links now open in your default system browser, as expected.

## v1.1.0 — Open from Hugging Face (2026-06-25)

- **`chaty://` deep links** — Chaty now registers a URL scheme and handles `chaty://open_from_hf?model=<repo>&file=<file>`: it focuses the window and opens the downloader pre-filled with that Hugging Face repo (auto-starting the file if one is named). This is the groundwork for a one-click **“Use this model → Chaty”** entry on Hugging Face GGUF pages, with a launcher page that sends people without Chaty to the download instead.

## v1.0.1 — Canvas fixes (2026-06-25)

- **Canvas edit & fix reliability** — the *Fix* and edit actions could fail with “no HTML in the output” on smaller local models (they couldn't reproduce an exact in-place patch). Chaty now accepts either a fast patch *or* a full-file rewrite — whichever the model produces — so an edit always lands.
- **Canvas export** — a page opened in the browser is now saved as `canvas-*.html` instead of being named like (and mixed in with) Deep Research reports.
- **CI** — the backend test job now builds in release mode so the bundled ONNX Runtime links correctly.

## v1.0.0 — Design Canvas, command palette, and a 1.0 polish pass (2026-06-24)

Chaty reaches 1.0: a new flagship **Design Canvas**, a command palette, conversation
and data management, and a round of reliability, accessibility and testing work.

### Design Canvas — a local, self-healing design studio
- **Iterate on a live page** — open any single-file HTML the model produces into a split studio: a live preview on one side, an instruction box on the other. Ask for changes in plain language and Chaty regenerates the whole page — all on-device, using your loaded model (great with Chaty's own web-design fine-tune).
- **Version history** — every generation is saved as a version you can switch between and revert to, labelled with what changed.
- **Self-healing** — the preview watches for runtime errors (uncaught exceptions, failed resource loads, unhandled rejections) and, when one happens, offers to send it to the model to fix — with a one-click **Fix**. Every fix asks first (it never auto-sends), so there's no runaway loop, and you can mute the prompt for the session.
- **Export** — save the current version as a standalone `.html` or open it in your browser.

### Command palette
- **⌘K / Ctrl+K** opens a fuzzy-searchable palette over actions, your loaded models, and recent conversations — new chat, switch/eject model, toggle the knowledge base or web search, open settings, jump to any conversation, and more.

### Conversation & data management
- **Pin, rename, and delete** conversations from the sidebar — pinned chats float to the top; renaming is inline; deleting now asks for confirmation.
- **Model files** — the model menu shows each model's size and lets you **delete** one you no longer need (guarded so it can't touch the model in use or anything outside the models folder), plus a one-click **eject** to unload the current model and return to the empty state.
- **Your data** — a new *Data* section in Settings to open the data folder for backup or clear all conversations.

### Reliability
- **No more white screens** — an error boundary catches any unexpected render error and shows a recovery screen (with a reload) instead of a blank window; your conversations are always safe on disk.

### Downloads
- **Time remaining** — the *Set up for me* recommender, the Hugging Face downloader, and the embedding-model download now all show an estimated time left alongside the progress bar.

### Accessibility
- Respects the OS **“reduce motion”** setting (animations and transitions are dropped), and adds a clear keyboard **focus ring** on controls.

### Under the hood
- A **unit-test baseline** (prompt/channel handling, search URL decoding, RAG chunking and ranking) plus a **CI workflow** that type-checks the frontend and runs the backend tests on every push.

## v0.9.0 — A redesigned interface (2026-06-23)

A major visual refresh that gives Chaty its own identity instead of the generic chat-app look.

- **New look** — a deeper, cooler dark palette, with the brand green used deliberately (focus rings, the send button, status), an ambient brand glow on the home screen, and refined typography.
- **Hand-drawn icon set** — every UI emoji is replaced with consistent stroke icons (settings, knowledge base, Deep Research, podcast, attachments, export, …) for a cleaner, more professional feel.
- **Composer** — a bolder send button, a green focus ring, and a subtle lift so the input reads as the main surface.
- **Sidebar** — a quiet status footer that shows the app version.
- **Light theme** brought to parity for all of the new elements.

## v0.8.2 — Chaty's own model in “Set up for me” (2026-06-21)

- **Built-in Chaty fine-tune** — the first-launch **“Set up for me”** recommender now offers **Chaty's own web-design model** alongside the Qwen3.5 and Gemma 4 picks: a Qwen3.5-4B fine-tune (Q4_K_M, ~2.7 GB) tuned for leaner, stronger single-file web/HTML design with built-in Chaty identity and grounded citations — pulled straight from [HuggingFace](https://huggingface.co/stevenpr/chaty-qwen3.5-4b-design-GGUF) with live progress. It's small enough to run on light machines, so it's offered in every hardware tier. The recommender grid now flows responsively to fit the extra card.

## v0.8.1 — Qwen3.5 model loading (2026-06-20)

- **Qwen3.5 support** — updated the bundled llama.cpp engine (`llama-cpp-2` 0.1.150) so Chaty can load **Qwen3.5** GGUF models, including quantized builds with the new Gated-DeltaNet (hybrid-SSM) layers and multi-token-prediction (NextN) tensors. Earlier builds failed these with a *"null result from llama cpp"* (upstream [llama.cpp #23347](https://github.com/ggml-org/llama.cpp/issues/23347)); they now load and offload to the GPU normally.

## v0.8.0 — Deep Research & a web search that actually works (2026-06-14)

A new **Deep Research** mode that runs many rounds of web search interleaved with
the model's own reasoning and writes a long, cited report you can export to PDF —
plus a complete rebuild of the web-search backend after the old single provider
was blocked, and a batch of macOS stability and quality fixes.

### Deep Research
- **Topic → cited report** — give it a subject and the model plans search queries, runs **multiple rounds** of web search interleaved with reasoning about what's still missing, then synthesizes a structured long-form report with inline `[n]` citations.
- **Topic-anchored** — the verbatim topic is always searched first, so results stay on subject even when a model derails into unrelated queries (notably uncensored finetunes on sensitive topics).
- **Honest references** — the references list contains *only* the sources the report actually cited (renumbered to stay contiguous); off-topic junk from a stray query is dropped rather than padded in.
- **One-click export** — save the report as **PDF** (rendered HTML opened in the system browser, which handles CJK and print-to-PDF reliably) or as **Markdown**.
- **Docked in the chat panel** with live progress (planning → searching → reasoning → writing), the queries being run, and accumulating sources; **cancel anytime**.
- Works fully from the 简体中文 UI; the report is written in the UI language.

### Web search — rebuilt to be reliable and free
- **The old path was fully broken.** DuckDuckGo started returning a bot-challenge page (HTTP 202) to every request, so web search — and anything built on it — failed for *all* users.
- **Multi-provider fallback chain**, all free and key-less: **Brave Search** (primary; high quality, excellent for Chinese) → Bing → DuckDuckGo (HTML/Lite) → Wikipedia → DuckDuckGo Instant Answer. The first provider with results wins.
- **Correct CJK handling** — Bing now uses the right market locale for Chinese-vs-English queries (a wrong locale was turning "刘华强" into "Milwaukee Brewers"); Bing redirect URLs are decoded to their real destinations.
- **Resilient** — a malformed or rate-limited response from any single provider no longer aborts the whole search; queries are spaced out so a run doesn't trip rate limits into the fallbacks.
- Refreshed browser User-Agent so requests aren't rejected as stale.

### Tools menu
- Reorganized into hover submenus: **知识库 / Knowledge base** → (retrieve · manage) and **联网 / Web** → (Deep Research · Web search), so the composer toolbar is less crowded.

### Fixes & polish
- **PDF export no longer crashes.** Opening files/links went through a path that does a manual `fork()`; in this multithreaded WebKit process that trips the libmalloc fork-child assertion on macOS and crashed the app (the slow, often-failing export button). All "open in default app" actions — PDF export, "Open models folder", and source-link clicks — now use a fork-free `posix_spawn`.
- **Hardware panel VRAM** now shows whole-device usage on Apple Silicon's unified memory (used / total system RAM), not just the current model's slice.
- **Better podcast voices** — the deep-dive podcast now uses the highest-graded female and male Kokoro voices (af_bella · A-, am_michael · C+) instead of a low-graded male voice; the voice picker is labeled with each voice's overall grade.

### Maintenance
- Bumped the GitHub-maintained CI actions to v5 (Node 24 runtime).

## v0.7.0 — Local knowledge base & deep-dive podcast (2026-06-12)

A fully-offline RAG knowledge base, traceable citations, and a NotebookLM-style
audio "deep dive" — plus quality-of-life fixes across downloads and macOS install.

### Local knowledge base (RAG) — hushdoc-style, high precision, fully offline
- **Index your documents** — PDF, text, Markdown, code, and **images** (via the same OCR engine as attachments) are chunked (paragraph-aware, ~800 chars / 120 overlap) and embedded locally.
- **Multilingual embeddings** — bge-m3 (1024-d, zh+en) runs through llama.cpp on its own worker thread with a persistent embeddings context, GPU-accelerated and independent of the chat model. One-time ~0.7 GB download; **cancelable**.
- **Hybrid retrieval** — dense cosine + BM25 (ASCII words + CJK uni/bigrams) → reciprocal-rank fusion → MMR diversification → neighbor-chunk expansion. All on-device.
- **Strict grounding** — when the knowledge base is on, the model answers *only* from the retrieved passages and explicitly says "not covered by the current documents" instead of fabricating.
- **Custom query scope** — enable/disable individual documents to control exactly what's searched.
- **SQLite vector store** in app data (vectors as f32 blobs); add/remove/re-index documents from the knowledge-base panel with live indexing progress.

### Citations & traceability
- **Inline citation anchors** — the model marks each sourced sentence with a numbered superscript 【N】; hovering an anchor previews the cited passage. Works for both knowledge-base and web sources.
- **Source chips** now carry a hover preview of the cited snippet (not just the title).
- Knowledge-base retrieval shows its own "Searching the knowledge base…" status (no longer the web-search label); a combined label covers KB + web together.

### Deep-dive podcast (NotebookLM-style)
- Turn the enabled knowledge-base documents into an **English two-host conversation**, written by the chat model and grounded strictly in your sources.
- **Alternating Kokoro voices** (one female, one male) read it aloud, synthesized line-by-line.
- **Progress bar + estimated time remaining**; other LLM features are **locked** during generation for stability, and you can **cancel anytime**.
- **Export the audio** as a `.wav` file. (Podcast output is English-only, but the feature is fully usable from the 简体中文 UI.)

### Downloads
- **Cancelable everywhere** — the first-launch "Set up for me" recommender, the HuggingFace repo downloader, and the embedding-model download all have a cancel button; partial `.part` files are cleaned up.

### macOS install
- **Documented first-launch path** — the release page and README now explain clearing Gatekeeper quarantine (`xattr -dr com.apple.quarantine /Applications/Chaty.app`) or using **System Settings → Privacy & Security → Open Anyway**. The app is ad-hoc signed with the right entitlements (mic, JIT, library validation for bundled ONNX dylibs) and a hardened runtime.

## v0.6.0 — macOS (Apple Silicon) port (2026-06-11)

Chaty now runs natively on Apple Silicon Macs, alongside Windows.

### macOS support
- **Metal GPU backend** — selected per target via a feature-multiplexer crate; Windows keeps Vulkan unchanged. On unified memory, all layers are offloaded when the model fits (`recommendedMaxWorkingSetSize` budget), with P-core-only worker threads.
- **Native window chrome** — traffic lights (`titleBarStyle: Overlay`), Dock-icon reopen, menu-bar tray, `Cmd+Shift+Space` global hotkey.
- **Clean quit on every path** — tray Quit, app-menu Quit and Cmd+Q no longer trip ggml/ONNX teardown crashes ("Chaty quit unexpectedly").
- **`.dmg` packaging** with entitlements (mic, JIT, library validation for the bundled ONNX dylibs); CI builds the dmg headlessly via `hdiutil`.
- **Native microphone capture** (CoreAudio/cpal) — WKWebView never exposes capture devices to embedded apps, so recording bypasses it entirely; devices are scanned (no phantom default-device failures) and the system mic consent is requested properly.

### Model support
- **Gemma 4** — native renderer for the `<|turn>role …<turn|>` format, `<|think|>` thinking control, `<|channel>thought` reasoning folded into the think panel, turn-boundary stop insurance.
- **Qwen 3.5 / 3.6** — pre-opened `<think>` handling (synthetic open tag for the UI), reliable no-think (empty think block), detected by GGUF architecture so community finetunes with custom templates behave too; the dead `/no_think` soft switch is never sent to 3.5+.
- **Robust template fallback chain** — embedded template → system-role folding → per-architecture built-in → ChatML, so unusual GGUFs still chat.
- Families covered: **Llama 3, Gemma 3, Gemma 4, Qwen 3, Qwen 3.5/3.6**.

### Memory & model switching
- **Synchronous eject before load** — switching models fully tears down (and verifies release of) the old model before the new one loads; no more unified-memory swap freezes. mmap is disabled on macOS (Metal-wired pages of mmap'd MoE models never returned to the kernel).
- **Model load progress bar** (eject → weights % → ready) in the titlebar and model chip.
- **Pre-flight guard** — models that cannot physically fit in RAM are refused with a clear message.
- **Context auto-fit** — "Auto" now uses as much of the model's trained context as memory allows (KV-cache-size aware); custom values are capped to fit, with a visible notice when clamped; the settings slider adapts to the loaded model's trained length.

### Chat & UI
- **Stop reason** shown after each reply (finished / length / context full / stop sequence / cancelled).
- **Focused thinking view** — while reasoning streams, a small window follows the newest text with older lines fading out; expandable as before.
- Circular context-usage ring (amber > 80 %, red > 95 %).
- **Unlimited reply length by default** (opt-in cap in settings); "Reload to apply" button under the context setting.
- **Playable HTML preview** — single-file web games work (keyboard focus + localStorage shim in the sandbox).
- Mermaid: theme-aware, looser parsing, and visible error messages instead of silently showing raw code.
- Higher-contrast light theme; "Open models folder" in the model menu; backend errors are bilingual (中文/English).
- GPU/memory usage in the hardware panel now reports the app's real footprint.

### Release engineering
- **Cross-platform release CI** — pushing a `vx.y.z` tag builds the Windows installer and macOS dmg and publishes both to one GitHub Release (version consistency is checked against the tag).
- `scripts/bump-version.sh` syncs the version across `package.json`, `tauri.conf.json`, `Cargo.toml` and `Cargo.lock`.
- The in-app updater picks the right asset per platform (`.exe` / `.dmg`).

## v0.5.x and earlier

See the [release history](https://github.com/Fangyuan025/Chaty/releases) — drag-drop attachments, sampling controls & presets, voices, themes, export/search, model downloader, Mermaid, Qwen3.5 thinking control, and more.
