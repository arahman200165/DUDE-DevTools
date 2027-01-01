import { useEffect, useState } from 'react';
import { getCaptureQueueStore } from '../savesphere/capture/queue';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Label, Section } from './primitives';

export const WORK_DEVICE_HINT =
  'Off by default and set for this phone only, never synced. When on, every capture made on this phone is labelled work and your Hub is told this is a work device. Watched folders, the mirror and Microsoft connections are not set up on the phone.';

/**
 * Settings > SaveSphere > Work device on Android (PD-193, PD-290). The switch is the capture queue's marker file, so the share intake and the capture screen read the same answer; the Hub learns it with the next
 * sync state report. Of PD-193's three effects the employer-policy reminder has nothing to stand in front of here.
 */
export function SaveSphereWorkDevice() {
  const { actions } = useWorkbench();
  const [on, setOn] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    getCaptureQueueStore().workDevice().then(value => { if (active) setOn(value); }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);

  const toggle = (): void => {
    if (on === null) return;
    const next = !on;
    setFailed(false);
    // A sync that cannot run now (offline, not paired) is not a failure: the next one carries the flag.
    getCaptureQueueStore().setWorkDevice(next).then(() => { setOn(next); void actions.syncNow(); }).catch(() => setFailed(true));
  };

  return <Section title="Work device">
    <Button testID="work-device-toggle" title={`This is a work device: ${on === true ? 'on' : 'off'}`} selected={on === true} disabled={on === null} onPress={toggle} />
    <Label muted>{WORK_DEVICE_HINT}</Label>
    {failed && <Label accessibilityRole="alert">The setting could not be saved on this phone.</Label>}
  </Section>;
}
