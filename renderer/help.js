// In-app "How to Use" guide. Plain HTML sections; the app adds a contents list.
export const HELP_SECTIONS = [
  {
    id: 'quick', title: 'Quick start',
    html: `
      <p>MSP StageQ plays your songs like a cue list and runs your lights from each song's playhead, so the lighting always matches where the song is. Five steps get you from nothing to a running show:</p>
      <ol>
        <li><b>Patch your lights.</b> In <b>Patch</b>, choose a fixture type, how many, and the start address. Then click <b>Add</b>.</li>
        <li><b>Make some looks.</b> In <b>Scenes &amp; FX</b>, click <b>+ New</b>, tick some fixtures, and pick a colour or move the faders. The stage preview on the right shows the look as you build it. Tick <b>Send to rig</b> to see it on the real lights.</li>
        <li><b>Add songs.</b> In <b>Show</b>, click <b>+ Audio</b>, or drag audio files onto the cue list.</li>
        <li><b>Light each song.</b> Select a song, pick a look under <b>Look</b> above the waveform, and double-click the waveform where it should change. Or press <b>GO</b>, arm <b>● Rec</b>, and tap 1-9 in time with the music.</li>
        <li><b>Connect your DMX.</b> In <b>Settings → DMX output</b>, choose your interface and click <b>Connect</b>, or just click the DMX status at the top and pick it. The dot turns green when it's connected and red when it isn't.</li>
      </ol>
      <p>Then press <b>Space</b> to GO. Press <b>Esc</b> at any time to stop everything.</p>`,
  },
  {
    id: 'cues', title: 'Running the show',
    html: `
      <p>The cue with the <b>▶</b> marker is on standby. <b>GO</b> (Space) fires it and moves standby to the next cue. Click any cue, or use ↑ ↓, to change what's on standby. Double-click a cue to fire it straight away without moving standby.</p>
      <ul>
        <li><b>Audio cue</b> plays a song with its own volume, fade-in, start/end trim, lighting timeline and timecode.</li>
        <li><b>Light cue</b> fades the stage to a look over a set time. It takes over from any song timeline that is running.</li>
        <li><b>Stop cue</b> fades out all audio. The lights hold.</li>
      </ul>
      <p><b>Right-click</b> a cue for quick actions: fire it, rename, duplicate, replace the file, show it in Finder, turn SMPTE on or off, set what happens next, insert a new cue after it, move it or delete it. Right-click empty space in the list to add a cue.</p>
      <p><b>Then</b> controls what happens next. <i>Auto-continue</i> fires the next cue at the same time, for example a song together with a light cue. <i>Auto-follow</i> fires the next cue when this one finishes, so songs can run back to back.</p>
      <p><b>Pre-wait and post-wait.</b> A cue's <i>Pre-wait</i> is how long it waits after GO before it starts (the Status column counts it down). <i>Post-wait</i> delays the next cue: with Auto-continue it fires that long after this cue starts, and with Auto-follow that long after it ends. Stop all and Panic cancel any waits.</p>
      <p><b>Panels.</b> Click <b>▤ Panels</b> at the top right to show or hide any panel on the page you're on (the cue list, cue info, stage view, timeline, Live buttons, side panels and so on). Each computer remembers its own layout. <i>Show all</i> brings everything back.</p>
      <p><b>Panic</b> (Esc) stops all audio at once and, unless you turn it off in Settings → Live show, also blacks out the lights and releases every Live button. Press <b>B</b> to bring the lights back. <b>House</b> (H) brings up a working light on every fixture that overrides everything, including Blackout and the GM. Choose its level or a scene in Settings → Show defaults.</p>
      <p><b>Pause</b> (P) holds all audio and the lights freeze with it. <b>Stop all</b> (.) fades out the audio. To stop <i>one</i> cue, click the red <b>■</b> at the end of its row while it plays, right-click it and choose <i>Stop this cue</i>, or press <b>,</b> (comma): that stops the selected cue if it's playing, otherwise the cue you started last (handy if you fired two by accident). It uses the stop fade from Settings and also cancels a cue's pre-wait. <b>Panic</b> (Esc) stops all audio in 0.3 s. <b>Blackout</b> (B) and the <b>GM</b> (grand master) fader only affect intensity and colour channels, so moving heads don't swing home.</p>
      <p>Click anywhere on a playing song's waveform to jump there. The lights snap to the right look for that moment.</p>`,
  },
  {
    id: 'timeline', title: 'Lighting timeline',
    html: `
      <p>Each song has its own lighting timeline under the cue list. Coloured markers are looks, and the shaded ramp after each one is its fade time.</p>
      <ul>
        <li><b>Start, end, fades and volume:</b> drag the light-blue <b>START</b> and <b>END</b> lines to trim the song, the small squares to set the fade in and fade out, and the level line between them up or down to set the volume (it clicks to 0 dB; drag to the bottom for silent). Hold ⌥ (Alt) to move start/end off the snap grid. Changes apply while the song plays, and the same values are in the cue info, where you can type them.</li>
        <li><b>Add a look:</b> double-click the waveform, press <b>M</b> at the playhead or cursor, or use <b>Add at playhead</b>.</li>
        <li><b>Record live:</b> arm <b>● Rec</b> (R) while the song plays and press <b>1-9</b> to drop scenes 1-9 at the playhead.</li>
        <li><b>Move a marker:</b> drag it, or select it and press ← → to nudge by 0.1 s (hold ⇧ for 1 s). You can also type an exact time in the list below.</li>
        <li><b>Delete:</b> right-click a marker, or select it and press ⌫.</li>
        <li><b>Zoom:</b> ⌘-scroll (Ctrl-scroll on Windows) or the − + buttons. Plain scroll moves along the song.</li>
        <li><b>Layout:</b> the menu at the right of the timeline toolbar puts the cue info <i>under the waveform</i> (full width), <i>swaps</i> it with the waveform (toggle with the Waveform / Cue info buttons or I), or puts it <i>beside the cue list</i>. Untick <b>Stage view</b> above the cue list to hide the stage for audio-only shows. Both are saved on this computer and also in Settings → Appearance.</li>
        <li><b>Programming without playing:</b> with the song stopped, click to set the blue dashed cursor, then tick <b>Live preview</b> to see the look at that point on the rig and the virtual stage. <b>▶ From cursor</b> plays from there. While a song is playing or paused, the lights always follow the song, and clicking the waveform jumps the song to that point (Live preview does nothing then).</li>
      </ul>
      <p>A look only changes the channels it contains. Anything it doesn't touch keeps its previous level, so you can layer a "movers only" look over a colour wash.</p>`,
  },
  {
    id: 'looks', title: 'Looks and fixtures',
    html: `
      <p><b>Fixture library.</b> In <b>Patch</b>, the Type list starts with <b>From the fixture library</b>: search for your fixture by brand and model (around 640 real fixtures, from the Open Fixture Library), pick the <b>mode</b> that matches the DMX mode set on the fixture, then choose how many and the start address. Channels are named so colour pickers, effects, Blackout and the GM work straight away. Shutters that are closed at 0 are opened automatically, so the fixture isn't dark when a look doesn't set them. Not listed? Use a Generic type or Custom and type the channels.</p>
      <p><b>Patch</b> lists your fixtures and their DMX addresses on universe 1. The built-in types cover dimmers, RGB/RGBW pars and LED bars, RGBWA+UV, and a basic 8-channel moving head. For anything else, use <b>Custom</b> and list its channels in order, for example <code>Dimmer, Red, Green, Blue, Strobe</code>. Channel names matter: StageQ recognises Dimmer, Red, Green, Blue, White, Amber, UV, Strobe, Pan and Tilt.</p>
      <p>In <b>Scenes</b>, tick several fixtures and moving one fader moves the same channel on all of them. The colour dots and the Intensity slider also apply to every ticked fixture. Faders you touch become part of the look. Click a value to take that channel out of the look again.</p>
      <p><b>Channels that do several things.</b> Many fixtures use one channel for different jobs across 0-255, for example <i>0-7 no flash, 8-255 strobe slow to fast</i>, or a Mode channel with manual, fixed colours, fades, jumps and sound mode. Those channels get a menu under their fader in Scenes &amp; FX: pick a function and StageQ sets a value in the middle of its range, and the fader stays free for fine-tuning. Library fixtures already know their ranges. For anything else, click <b>Channels…</b> next to the fixture in Patch and type them from the manual, one per line (<code>0-10 Off</code>, <code>11-255 Strobe slow to fast</code>). Tick <i>Apply to all fixtures of this type</i> to do the whole rig at once.</p>
      <p><b>Czgor 36W RGB Par:</b> choose <b>Czgor 36W RGB Par (7ch)</b> under Generic in Patch, with the par set to its 7-channel DMX mode. Channel 6 (Mode) must be in <i>Manual</i> (0-10) for the colour faders to work; the other modes run the par's own fades, jumps or sound programme at the speed set on channel 7.</p>
      <p><b>Importing fixture files.</b> In Patch, <b>Import fixture file…</b> reads an Open Fixture Library <code>.json</code> (download one from open-fixture-library.org) or a QLC+ <code>.qxf</code> file. The fixture appears at the top of the library list, ready to add, and stays available on this computer.</p>`,
  },
  {
    id: 'chases', title: 'Chases and effects',
    html: `
      <p>In <b>Scenes &amp; FX</b>, switch between <b>Scenes</b>, <b>Chases</b> and <b>Effects</b> at the top of the list.</p>
      <ul>
        <li>A <b>chase</b> steps through scenes in time. Set the speed in BPM and how many beats each step lasts. Choose <i>Loop</i>, <i>Bounce</i> or <i>Random</i>, and add a crossfade so steps blend into each other.</li>
        <li>An <b>effect</b> is a built-in movement: <i>Strobe</i>, <i>Pulse</i> and <i>Sweep</i> work on intensity over whatever look is on stage. <i>Colour fade</i> and <i>Rainbow</i> take over the colour. Tick the fixtures it should run on (none ticked means all). <i>Spread</i> offsets the fixtures so the effect ripples across the rig.</li>
        <li>Tick <b>Follow tap tempo</b> to lock a chase or effect to the tempo you tap on the Live page.</li>
        <li>Every chase and effect has its own <b>Speed knob</b>, separate from the BPM and tap tempo: drag it up to go faster (up to 4×) or down to go slower (down to ¼×). Double-click it for 1×. It also works when the chase or effect follows tap tempo.</li>
        <li><b>+ Preset…</b> adds a ready-made chase or effect: rainbow, breathe, strobes, sweep, red/blue, fire, ocean and sunset effects, and chases such as red-green-blue, rainbow, odd/even, one at a time and a bouncing "knight rider". Chase presets make the scenes they need from your patched fixtures (named <i>Preset · …</i>), so you can change them afterwards.</li>
        <li>The <b>Stage preview</b> on the right shows it as you edit. Tick <b>Send to rig</b> to watch it on the real lights too.</li>
      </ul>
      <p>To put one on a song, pick it under <b>Look</b> above the waveform and double-click the waveform. Chases and effects show as blocks on the top row of the lane. Drag a block to move it, drag its right edge to make it longer or shorter, and set its fade in the list below. It fades in and out by that time and plays over the song's looks.</p>`,
  },
  {
    id: 'live', title: 'Live page',
    html: `
      <p>The <b>Live</b> page is a grid of buttons for busking: fire any scene, chase or effect on demand, over the top of the cue list and song timelines.</p>
      <ul>
        <li>Click a button to fire it. <i>Toggle</i> buttons stay on until you click again. <i>Flash</i> buttons stay on only while you hold them.</li>
        <li>The latest button wins where two use the same channels. Releasing a button hands those channels back to the timeline or last cue.</li>
        <li><b>⟲ Back to show</b> (⇧X) lets go of every live button and every mover you aimed by hand, and fades back to what the show is doing over the time next to it (2 s unless you change it). <b>Release all</b> (X) does the same straight away, using each button's own fade. <b>Live master</b> scales all live buttons together.</li>
        <li><b>Touching buttons take turns</b> (like Lightkey): buttons that sit side by side or one above the other work as a group, so turning one on turns the others it touches off. They show ⇋. Leave an empty cell between buttons you want to have on together. Flash buttons are never part of a group. Untick it on the toolbar to turn this off. (Shows made before this version start with it off, because all their buttons touched.)</li>
        <li>Chase and effect buttons have their own small <b>speed knob</b>: drag it up or down (double-click for 1×). It works on top of the chase's or effect's own speed.</li>
        <li>The <b>Stage</b> view on the right shows the live output on your virtual stage as you fire buttons. Click <b>Bigger</b> to enlarge it, or double-click it to open the Stage tab.</li>
        <li><b>TAP</b> (T) a few times in time with the music to set the BPM. The dot flashes on the beat.</li>
      </ul>
      <p>Tick <b>Edit buttons</b> to lay out the grid: empty cells show as <b>+</b>, so click one to add a button there. Drag a button to move it, and drag its bottom-right corner (or set <i>Size</i>) to make it wider or taller. Choose what each button fires and set its label, colour, fade and mode in the side panel. <b>Columns</b> sets how wide the grid is. Buttons with the same <b>Group</b> name replace each other, like radio buttons.</p>
      <p><b>Keys and foot pedals.</b> In edit mode, click <b>Set</b> next to <i>Key or foot pedal</i> and press the key or pedal. Most USB foot pedals type a normal key such as Page Down. On the Live page a button key wins over the normal shortcut. On other pages it only fires if the key isn't already a shortcut.</p>`,
  },
  {
    id: 'sandbox', title: 'Sandbox: try before you keep',
    html: `
      <p>In <b>Scenes &amp; FX</b>, the <b>Stage preview</b> on the right always shows the scene, chase or effect you've selected, without touching the real lights. Tick <b>Send to rig</b> to see it on the rig too.</p>
      <p>Click <b>Try in sandbox</b> (under the preview, or press S) to experiment safely. A purple bar shows you're in the sandbox.</p>
      <ul>
        <li>The real lights <b>hold the look they had</b> when you went in. The virtual stage shows everything you try: new scenes, chases, effects, Live buttons, timeline edits.</li>
        <li>Tick <b>Send to rig</b> to see it on the real lights too.</li>
        <li><b>Keep changes</b> leaves the sandbox and keeps your edits (then save as usual). <b>Throw away</b> puts the show back exactly as it was.</li>
        <li>Saving is blocked while you're in the sandbox, so trial edits never end up in your show file by accident.</li>
      </ul>`,
  },
  {
    id: 'snap', title: 'Snap to grid and lining up',
    html: `
      <p><b>Timeline.</b> Tick <b>Snap to grid</b> above the waveform and choose the grid size: a fraction of a second, a <i>Beat</i> or a <i>Bar</i>. For Beat and Bar, set the song's <b>tempo</b> and <b>First beat at</b> in the cue inspector so the grid sits on the music. Markers and blocks you add or drag then land on the grid.</p>
      <p>While you drag, a guide line shows the exact time. It turns <span style="color:#7fae1e"><b>green</b></span> when the marker is on the grid or lined up with another marker or block edge. Markers also pull towards each other when they're close, even with snapping off. Hold <b>Alt/Option</b> while dragging to move freely.</p>
      <p><b>Virtual stage.</b> Tick <b>Snap to grid</b> to place fixtures on a grid, and <b>Guides</b> to show green lines when a fixture lines up with another one or the centre of the stage. Shift-click (or ⌘-click) to select several fixtures and drag them together. <b>Line up row</b>, <b>Line up column</b> and <b>Space evenly</b> tidy up the selected fixtures. Hold Shift while dragging to turn snapping on or off for that drag, or Alt to ignore guides.</p>`,
  },
  {
    id: 'stage', title: 'Virtual stage',
    html: `
      <p><b>Stage</b> draws every fixture with the colour, intensity, strobe and pan/tilt it's receiving right now. That's the real DMX output, so you can program a whole show on a laptop with no rig. A small version sits under the cue inspector on the Show tab.</p>
      <p>Drag fixtures to where they hang (hold ⇧ to snap). Click one to choose how it's drawn and to set its aim and beam width. You can also adjust the background, floor height and haze.</p>
      <p><b>Light the set</b> (on by default) makes the backdrop and floor show the light your fixtures throw on them: pools on the floor, spill and bounce on the backdrop, and colours mixing where beams overlap (red and blue make magenta, just like the real thing). <i>Set</i> and <i>Floor</i> choose what colour they are under white light. <b>Backdrop image…</b> puts a photo of your stage, venue or drape behind the rig, and the lights fall on it. The image is saved inside the show file.</p>
      <p><b>2D and 3D.</b> Every stage view has a <b>2D / 3D</b> switch in its top-right corner (each view remembers its own). In 3D, drag empty space to orbit around the stage, right-drag or Shift-drag to slide the view, scroll to zoom, and double-click empty space (or ↺) to go back to the audience view. On the Stage tab you can drag a fixture in 3D to slide it across the stage (how far downstage it is), or hold Option (Alt) while dragging to raise it or lower it all the way to the floor. In 2D, drag a light below the floor line to stand it on the floor: the lower you drop it, the further downstage it stands. Click a fixture to set whether it's hung or on the floor, how far downstage it is, and (for fixed lights) how far it leans or tilts toward the audience. With nothing selected you can set the stage's width, depth and height.</p>
      <p><b>Trusses.</b> Use <b>+ Add truss…</b> to build the rig like the real one: box or triangle truss, a pipe, a tower, a circle truss, or a goalpost (two towers with a truss across the top). Drag a truss in the 2D view to move it, and click it to set its length, height above the floor, how far downstage it is and which way it runs. Drag a light onto a truss to hang it there: it moves with the truss from then on (drag it off to take it down). The towers of a goalpost grow and shrink with the truss on top. Each kind of fixture has its own icon in 2D: pars are cans, spots are longer cans, moving heads show their base and yoke, bars show their cells and blinders their lamps.</p>
      <p><b>Moving heads.</b> Every mover shows a white line for the way its head faces and a <b>target ring</b> where the beam lands, even when it's dark (a dashed line shows where it would go). Click a mover to see its pan and tilt in degrees. To aim one:</p>
      <ul>
        <li>In <b>Scenes &amp; FX</b>, drag the mover or its target ring on the stage preview (2D or 3D) to where you want it. The Pan and Tilt (and their fine channels) go into the scene. If several movers are ticked, they all point at the same spot.</li>
        <li>Each mover's card has a <b>position pad</b>: drag the dot for pan (across) and tilt (up and down). Double-click it to centre the head.</li>
        <li>On the <b>Live</b> page, drag a mover on the stage view to aim it by hand during the show. It holds that position over everything until you release it in the side panel or press <b>Release all</b>.</li>
      </ul>
      <p>Library fixtures know their own pan and tilt range. For others, or if a head moves the wrong way on the real rig, click it on the Stage tab and set its pan and tilt range, which way it faces at centre pan, or tick <b>Invert pan</b> / <b>Invert tilt</b>.</p>`,
  },
  {
    id: 'dmx', title: 'DMX setup',
    html: `
      <p><b>USB (DMXking ultraDMX Micro / ultraDMX Pro, Enttec DMX USB Pro):</b> plug it in, then go to <b>Settings → DMX output</b>, choose <i>USB</i>, and pick your interface. The list shows the device's name (for example <i>DMXking ultraDMX MAX</i> or <i>Enttec DMX USB Pro</i>) with its port, and ★ marks the likely ones. Once connected, the top bar shows the device's name too; hover over it to see the port.</p>
      <p><b>The DMX status at the top</b> is green when DMX is going out and red when it isn't (for example the interface is unplugged). Click it to see the USB interfaces plugged in right now, pick one, <b>Rescan</b>, <b>Connect / Reconnect</b> or <b>Disconnect</b>. If the interface is unplugged during a show, StageQ reconnects by itself when it's plugged back in, even if it comes back on a different port. Windows needs the FTDI VCP driver from DMXking or Enttec.</p>
      <p><b>Network (DMXking eDMX nodes, consoles, visualisers):</b> choose <i>Art-Net</i> or <i>sACN</i>. Enter the node's IP for unicast (best), or leave the broadcast address. Art-Net universes start at 0 and sACN at 1.</p>
      <p>StageQ refreshes DMX at a steady rate even when nothing is changing. The <b>DMX monitor</b> in Settings shows all 512 channels live, which helps when you're checking addresses.</p>`,
  },
  {
    id: 'audio', title: 'Audio and SMPTE timecode',
    html: `
      <p>In <b>Settings → Audio & timecode</b>, choose your audio interface and which outputs carry the music (a stereo pair).</p>
      <p><b>LTC timecode:</b> set <i>LTC on output</i> to a spare interface output and pick the frame rate your other gear expects. Each song sends its own timecode, sample-locked to the audio. The start time is set in the song's inspector under <i>TC at file start</i>, and new songs get 01:00:00:00, 02:00:00:00 and so on. The yellow readout under the clock shows the timecode being sent.</p>
      <p>Keep LTC off your PA. It's a loud square-wave signal meant for a console or lighting desk input.</p>
      <p><b>Timecode in (chase):</b> to run lights from someone else's playback (a DAW, QLab, a video server), send their LTC into an input on your interface. In <b>Settings → Audio & timecode → Timecode in</b>, tick <i>Follow incoming SMPTE LTC</i>, pick the device and input, and set the frame rate above to match. StageQ finds the song whose <i>TC at file start</i> range covers the incoming time and runs its lighting timeline at that point. Choose <i>Play the audio cue too</i> if StageQ should also play that song, locked to the timecode. When timecode stops, the lights hold (and chased audio stops) after the <i>Keep going for</i> time. While timecode is arriving, the readout under the clock turns gold and shows <i>IN</i>. On a Mac the first time you turn it on, macOS asks to allow microphone access: that's the audio input, allow it.</p>`,
  },
  {
    id: 'midi', title: 'MIDI control',
    html: `
      <p>Any MIDI controller, keyboard, pad, foot controller or another computer can run StageQ. Set it up in <b>Settings → MIDI</b>. <i>Listen to</i> picks one input or all of them. <i>Last received</i> shows what's arriving, which is handy for checking a cable.</p>
      <p><b>Mapping:</b> choose what you want (GO, Panic, Pause, Blackout, House lights, Tap tempo, a cue, a live button…), click <b>Learn</b>, then press the note, pad or button. Notes and program changes press; a CC presses when it goes past halfway and releases when it comes back. <i>Grand master</i> and <i>Live master</i> follow a CC fader.</p>
      <p><b>Live buttons:</b> select a button on the Live page and click <b>Learn</b> next to MIDI. Flash buttons stay on while the note is held.</p>
      <p><b>MIDI Show Control (MSC):</b> GO, STOP and RESUME work with no setup. GO with a cue number fires that cue; GO with no number is the GO button. STOP pauses everything (or stops the named cue), RESUME carries on, and ALL_OFF / RESET is Panic. Set the device ID if your controller talks to more than one machine (127 answers everything).</p>
      <p>Mappings are saved with the show, so each show can have its own controller layout.</p>`,
  },
  {
    id: 'files', title: 'Saving and files',
    html: `
      <p>Shows are saved as <code>.stageq</code> files (File → Save, ⌘S). Audio is linked, not copied, so keep your songs in the same place, or use <b>Replace file…</b> in the inspector if they move. StageQ also autosaves after every change, so an unexpected quit doesn't lose work.</p>
      <p>⌘Z and ⇧⌘Z undo and redo almost any edit.</p>`,
  },
  {
    id: 'backups', title: 'Autosave, backups and updates',
    html: `
      <ul>
        <li><b>Autosave:</b> every change is kept a moment after you make it. If the app or the computer crashes, MSP StageQ opens with your unsaved changes and a green bar asking whether to keep and save them or go back to the last saved version.</li>
        <li><b>Backups:</b> a copy of the show is written every time you save and every few minutes while you're working (Settings → Autosave &amp; backups). The newest 30 per show are kept. Use <b>File → Restore from Backup…</b> to open one.</li>
        <li><b>Saving is crash-safe:</b> the show is written to a temporary file first, so a crash mid-save never damages your show file.</li>
        <li><b>Updates:</b> when a new version is released, a bar at the top tells you. Click <b>Install update</b>: StageQ offers to save your show, downloads the new version (with a progress bar), then restarts on it. Because StageQ downloads it itself, a Mac doesn't ask for the Terminal or <i>Open Anyway</i> step. <b>Download page</b> still lets you install by hand. Turn the alert off or check by hand in Settings → About, or use Help → Check for Updates. (On a Mac, StageQ needs to be able to write to the folder it's in, such as Applications, which an administrator account can.)</li>
      </ul>`,
  },
  {
    id: 'bugs', title: 'Report a bug',
    html: `
      <p>Something went wrong? Use <b>Help → Report a Bug…</b> (or the button below). Describe what happened and what you were doing, and StageQ fills in an email to MSP with the version, your computer type, the DMX status and the recent log. You can read and change all of it, and nothing is sent until you press Send in your email app.</p>
      <p><button class="primary" data-act="report-bug">Report a bug…</button></p>
      <p><b>The log</b> is a small file kept on this computer only. It notes errors, crashes, the window not responding, DMX interfaces connecting and dropping, and updates. It doesn't contain your show. Open it with <b>Help → Show Log File</b>. If the email is cut short, attach that file instead.</p>`,
  },
  {
    id: 'support', title: 'Support StageQ',
    html: `
      <p>MSP StageQ is free. If it helps your shows, you can support its development with a PayPal donation. Any amount is appreciated.</p>
      <p><button class="primary" data-ext="https://paypal.me/OJSymister">Donate in US dollars (PayPal)</button>
        <button data-ext="https://paypal.me/OSymister">Donate in Jamaican dollars (PayPal)</button></p>
      <p class="muted small">The links open PayPal in your browser.</p>`,
  },
  {
    id: 'tips', title: 'Show-day tips',
    html: `
      <ul>
        <li>The clock at the top right shows the time of day. Click it to switch between 12- and 24-hour.</li>
        <li>Turn on <b>GO protection</b> in Settings so an accidental double-tap of Space can't skip a cue.</li>
        <li>Run through the show once with only the virtual stage, then connect the rig.</li>
        <li>Put a Light cue at the top of the list for your walk-in look and one at the end for the bow.</li>
        <li>Shortcuts can be changed in <b>Settings → Keyboard shortcuts</b>, for example to map GO to a foot pedal that sends a key press.</li>
      </ul>`,
  },
];
