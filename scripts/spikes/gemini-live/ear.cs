// The ear on this PC: Windows' own speech recogniser, told only the names of the buttons that are on the screen now. It listens to the same
// sound as Gemini, at the same time, and nothing leaves the PC. Compiled by ear.mjs with the compiler that comes with Windows.
//
// In, one line each:   N name|name|...   the buttons now       S   a command starts      A base64   16 kHz 16-bit mono sound      E   it has ended
// Out, one line each:  ready     B confidence|milliseconds|name|words   the button that was heard     W confidence|milliseconds||words   any words that were heard
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Speech.AudioFormat;
using System.Speech.Recognition;
using System.Threading;

/// <summary>Sound that is still being spoken: reading waits for more until the end is told.</summary>
class Spoken : Stream
{
    readonly Queue<byte[]> parts = new Queue<byte[]>();
    int at;
    bool ended;
    public long Bytes;

    public void Add(byte[] part) { lock (parts) { parts.Enqueue(part); Bytes += part.Length; Monitor.PulseAll(parts); } }
    public void End() { lock (parts) { ended = true; Monitor.PulseAll(parts); } }

    public override int Read(byte[] buffer, int offset, int count)
    {
        int done = 0;
        lock (parts)
        {
            while (done < count)
            {
                if (parts.Count == 0) { if (ended) break; Monitor.Wait(parts); continue; }
                byte[] part = parts.Peek();
                int n = Math.Min(count - done, part.Length - at);
                Buffer.BlockCopy(part, at, buffer, offset + done, n);
                done += n;
                at += n;
                if (at == part.Length) { parts.Dequeue(); at = 0; }
            }
        }
        return done;
    }
    public override bool CanRead { get { return true; } }
    public override bool CanSeek { get { return false; } }
    public override bool CanWrite { get { return false; } }
    public override long Length { get { return -1; } }
    public override long Position { get { return 0; } set { } }
    public override long Seek(long offset, SeekOrigin origin) { return 0; }
    public override void SetLength(long value) { }
    public override void Write(byte[] buffer, int offset, int count) { }
    public override void Flush() { }
}

/// <summary>One recogniser with a line of sound of its own. It answers only after the end was told, however long the person paused before it.</summary>
class Listener
{
    readonly SpeechRecognitionEngine engine = new SpeechRecognitionEngine(CultureInfo.GetCultureInfo("en-US"));
    readonly Action<RecognitionResult> tell;
    Grammar grammar;
    Spoken spoken;
    RecognitionResult best;
    bool finished, ended;

    public Listener(Action<RecognitionResult> tell)
    {
        this.tell = tell;
        // A pause does not end a command: the person does, by letting go of the key. Ten seconds is the most Windows allows.
        engine.EndSilenceTimeout = engine.EndSilenceTimeoutAmbiguous = TimeSpan.FromSeconds(10);
        engine.SpeechRecognized += (s, e) => { if (best == null) best = e.Result; };
        engine.RecognizeCompleted += (s, e) => { lock (this) { finished = true; if (ended) Answer(); else best = null; } };
    }
    void Answer() { tell(best); }
    public void Know(Grammar next) { if (grammar != null) engine.UnloadGrammar(grammar); engine.LoadGrammar(grammar = next); }
    public void Start()
    {
        best = null;
        finished = ended = false;
        spoken = new Spoken();
        engine.SetInputToAudioStream(spoken, new SpeechAudioFormatInfo(16000, AudioBitsPerSample.Sixteen, AudioChannel.Mono));
        engine.RecognizeAsync(RecognizeMode.Single);
    }
    public void Add(byte[] part) { spoken.Add(part); }
    public void End() { spoken.End(); lock (this) { ended = true; if (finished) Answer(); } }
}

static class Ear
{
    static readonly string[] Openers = { "open", "open the", "open my", "click", "click on", "press", "show", "show me the", "go", "go to", "turn on", "turn off", "switch on", "switch off" };

    /// <summary>What a person may say for one of the buttons: "Settings", "open the settings", "mute it".</summary>
    static Grammar For(string[] names)
    {
        var button = new Choices();
        for (int i = 0; i < names.Length; i++) button.Add(new SemanticResultValue(names[i], i));
        var asked = new GrammarBuilder();
        asked.Append(new GrammarBuilder(new Choices(Openers)), 0, 1);
        asked.Append(new SemanticResultKey("button", button));
        asked.Append("it", 0, 1);
        asked.Culture = CultureInfo.GetCultureInfo("en-US");
        return new Grammar(asked);
    }

    static void Main()
    {
        var output = TextWriter.Synchronized(new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true });
        string[] names = { };
        Action<string, RecognitionResult, string> say = (kind, r, name) => output.WriteLine(string.Format(CultureInfo.InvariantCulture, "{0} {1:0.000}|{2:0}|{3}|{4}",
            kind, r == null ? 0 : r.Confidence, r == null || r.Audio == null ? 0 : r.Audio.Duration.TotalMilliseconds, name, r == null ? "" : r.Text));
        // Two at the same time: one knows only the buttons and is quick and exact; the other takes any words, and shows when there was more to it.
        var buttons = new Listener(r => say("B", r, r == null ? "" : names[(int)r.Semantics["button"].Value]));
        var words = new Listener(r => say("W", r, ""));
        words.Know(new DictationGrammar());
        output.WriteLine("ready");
        string line;
        while ((line = Console.In.ReadLine()) != null)
        {
            switch (line[0])
            {
                case 'N': names = line.Substring(2).Split('|'); buttons.Know(For(names)); break;
                case 'S': buttons.Start(); words.Start(); break;
                case 'A': var part = Convert.FromBase64String(line.Substring(2)); buttons.Add(part); words.Add(part); break;
                case 'E': buttons.End(); words.End(); break;
            }
        }
        Environment.Exit(0);
    }
}
