import { SetupFrame } from '../v2/SetupFrame';

/** Setup > Security: a "coming soon" page until B4.3b. The route is gated `security.manage` (administrators). */
export function SecurityEntry() {
  return (
    <SetupFrame page="Security">
      <div className="gadget">
        <div className="g-head">
          <div className="g-titles">
            <div className="g-titlerow">
              <h1 className="g-title">Security</h1>
            </div>
            <div className="g-sub">Sign-in and session settings</div>
          </div>
        </div>
        <div className="g-body">
          <p className="rep-empty">Coming soon. These settings are not available yet.</p>
        </div>
      </div>
    </SetupFrame>
  );
}
