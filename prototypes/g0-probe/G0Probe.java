import android.os.IBinder;
import java.lang.reflect.Method;

/** G0 probe: run as shell via app_process; reads whether PSTN call audio can be intercepted. */
public class G0Probe {
  public static void main(String[] args) throws Exception {
    Class<?> sm = Class.forName("android.os.ServiceManager");
    IBinder binder = (IBinder) sm.getMethod("getService", String.class).invoke(null, "audio");
    Class<?> stub = Class.forName("android.media.IAudioService$Stub");
    Object audio = stub.getMethod("asInterface", IBinder.class).invoke(null, binder);
    Method m = audio.getClass().getMethod("isPstnCallAudioInterceptable");
    System.out.println("isPstnCallAudioInterceptable=" + m.invoke(audio));
    System.out.println("sdk=" + android.os.Build.VERSION.SDK_INT);
  }
}
