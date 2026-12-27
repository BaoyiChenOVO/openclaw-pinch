package app.cca.companion;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class CcaBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            if (CcaHubPoller.isEnabled(context)) {
                CcaHubPoller.scheduleRepeating(context);
            }
        }
    }
}
