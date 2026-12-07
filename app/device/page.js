import DeviceClient from "./DeviceClient";

export const metadata = { title: "Tandem device" };

// A browser stand-in for the physical device (Atom Echo button + mic, Pi +
// speaker). It speaks the same protocol the hardware will: POST
// /api/voice/turn, then perform the returned actions in order.
export default function DevicePage() {
  return <DeviceClient />;
}
