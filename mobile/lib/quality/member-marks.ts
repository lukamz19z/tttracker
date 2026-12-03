// Keep mobile imports on the shared V1 member-mark normalization contract.
// This re-export avoids a second parser that could diverge from web/offline data.
export {
  memberMarkMatches,
  memberMarksFromRecord,
  memberMarksLabel,
  normalizeMemberMarks,
} from "../../../lib/quality/member-marks";
