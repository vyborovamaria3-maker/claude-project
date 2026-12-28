import type {Metadata} from "next";
import TestHandoffReceiver from "../../../components/TestHandoffReceiver";
import { receiverConfig } from "../../../lib/local-site-handoff";
export const dynamic="force-dynamic";
export const metadata:Metadata={title:"POTAPoff | Test sign in",referrer:"no-referrer",robots:{index:false,follow:false}};
export default function TestHandoffPage(){
  // Always render the fragment scrubber, even when the feature is disabled.
  return <TestHandoffReceiver enabled={Boolean(receiverConfig())}/>;
}

