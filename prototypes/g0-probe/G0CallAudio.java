import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.os.IBinder;
import android.os.Looper;
import java.lang.reflect.Method;

/**
 * G0 call-audio probe, run as shell through app_process during an active cellular call.
 * Captures the downlink and injects a quiet tone into the uplink for a few seconds.
 * Only per-second peak/RMS levels are printed; no audio is stored (D08).
 */
public class G0CallAudio {
  static final int CALL_REDIRECT_PSTN = 1, VOICE_DOWNLINK = 3, USAGE_CALL_ASSISTANT = 17, RATE = 16000;

  public static void main(String[] args) throws Exception {
    Looper.prepare();
    int seconds = args.length > 0 ? Integer.parseInt(args[0]) : 10;
    Object audio = audioService();
    System.out.println("mode=" + audio.getClass().getMethod("getMode").invoke(audio));
    AudioFormat fmt = new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
        .setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_IN_MONO).build();
    AudioFormat outFmt = new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
        .setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build();

    AudioAttributes.Builder rab = new AudioAttributes.Builder();
    AudioAttributes.Builder.class.getMethod("setInternalCapturePreset", int.class).invoke(rab, VOICE_DOWNLINK);
    AudioRecord.Builder rb = new AudioRecord.Builder().setAudioFormat(fmt);
    // setAudioAttributes is a SystemApi on AudioRecord.Builder.
    AudioRecord.Builder.class.getMethod("setAudioAttributes", AudioAttributes.class).invoke(rb, rab.build());
    AudioRecord.Builder.class.getMethod("setCallRedirectionMode", int.class).invoke(rb, CALL_REDIRECT_PSTN);
    AudioRecord rec = rb.build();
    System.out.println("record.state=" + rec.getState());

    AudioAttributes.Builder tab = new AudioAttributes.Builder().setContentType(AudioAttributes.CONTENT_TYPE_SPEECH);
    AudioAttributes.Builder.class.getMethod("setSystemUsage", int.class).invoke(tab, USAGE_CALL_ASSISTANT);
    AudioTrack.Builder tb = new AudioTrack.Builder().setAudioAttributes(tab.build()).setAudioFormat(outFmt);
    AudioTrack.Builder.class.getMethod("setCallRedirectionMode", int.class).invoke(tb, CALL_REDIRECT_PSTN);
    AudioTrack track = tb.build();
    System.out.println("track.state=" + track.getState());

    rec.startRecording();
    track.play();
    short[] in = new short[RATE / 50], out = new short[RATE / 50];
    long phase = 0;
    for (int s = 0; s < seconds; s++) {
      long sumSq = 0; int peak = 0, frames = 0, written = 0;
      for (int f = 0; f < 50; f++) {
        int n = rec.read(in, 0, in.length);
        for (int i = 0; i < Math.max(n, 0); i++) { int v = Math.abs(in[i]); peak = Math.max(peak, v); sumSq += (long) in[i] * in[i]; }
        if (n > 0) frames++;
        for (int i = 0; i < out.length; i++, phase++) out[i] = (short) (3000 * Math.sin(2 * Math.PI * 440 * phase / RATE));
        int w = track.write(out, 0, out.length);
        if (w > 0) written++;
      }
      double rms = Math.sqrt(sumSq / (double) Math.max(1, frames * in.length));
      System.out.println("t=" + (s + 1) + "s downlink frames=" + frames + " peak=" + peak + " rms=" + (int) rms + " uplink written=" + written);
    }
    rec.stop(); rec.release(); track.stop(); track.release();
  }

  static Object audioService() throws Exception {
    IBinder b = (IBinder) Class.forName("android.os.ServiceManager").getMethod("getService", String.class).invoke(null, "audio");
    return Class.forName("android.media.IAudioService$Stub").getMethod("asInterface", IBinder.class).invoke(null, b);
  }
}
