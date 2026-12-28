import com.limelight.preferences.PreferenceConfiguration;
import com.limelight.nvstream.StreamConfiguration;

public class PlayerProfileTest {
    private static final String PREFIX = "openremote-player://v1/";

    public static void main(String[] args) {
        for (String invalid : new String[]{"2560x1440/144/0/auto", "1920x1080/144/151/hevc",
                "2560x1440/240/60/auto", "0x0/144/20/av1", "1280x720/60/10/h264?host=x", "1920x1080/144/40/other"}) {
            PreferenceConfiguration p = new PreferenceConfiguration();
            if (p.applyOpenRemoteProfile(PREFIX + invalid)) throw new AssertionError(invalid);
            if (p.openRemote) throw new AssertionError(invalid);
        }
        check("2560x1440/144/60/auto", 2560, 1440, 60000, PreferenceConfiguration.FormatOption.AUTO);
        check("1920x1080/144/40/hevc", 1920, 1080, 40000, PreferenceConfiguration.FormatOption.FORCE_HEVC);
    }

    private static void check(String settings, int width, int height, int kbps, PreferenceConfiguration.FormatOption format) {
        PreferenceConfiguration p = new PreferenceConfiguration();
        if (!p.applyOpenRemoteProfile(PREFIX + settings)) throw new AssertionError(settings);
        if (!(p.enablePerfOverlay && p.openRemote && p.videoFormat == format)) throw new AssertionError();
        if (!(p.framePacing == PreferenceConfiguration.FRAME_PACING_MIN_LATENCY)) throw new AssertionError();
        StreamConfiguration c = new StreamConfiguration.Builder()
            .setResolution(p.width, p.height).setRefreshRate(p.fps).setLaunchRefreshRate(p.fps).setBitrate(p.bitrate).build();
        if (!(c.getWidth() == width && c.getHeight() == height && c.getBitrate() == kbps)) throw new AssertionError();
        if (!(c.getRefreshRate() == 144 && c.getLaunchRefreshRate() == 144)) throw new AssertionError();
        System.out.println("PASS " + settings);
    }
}
