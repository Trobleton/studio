// Type-only: fails `tsc --noEmit` if Studio's own types stop fitting the compiler's inputs.
import type { KohadaShowAsset, ShowData, ShowItem, SongSection, TimelineEvent } from '../../../types/kohada';
import type {
  KohadaPageInput, StudioEventInput, StudioItemInput, StudioSectionInput, StudioShowInput,
} from '../types';

type Fits<A extends B, B> = A;

export type StudioTypesFit = [
  Fits<TimelineEvent, StudioEventInput>,
  Fits<SongSection, StudioSectionInput>,
  Fits<ShowItem, StudioItemInput>,
  Fits<ShowData, StudioShowInput>,
  Fits<KohadaShowAsset['pages'][number], KohadaPageInput>,
];
