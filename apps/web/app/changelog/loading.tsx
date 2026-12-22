import {
  HeroTabsSkeleton,
  PanelSkeleton,
  SkeletonText,
} from '@/components/kit/feedback/Skeletons';
import { CHANGELOG_AREAS } from '@/lib/orpc/schema/changelog';

import {
  CHANGELOG_TAB_LABELS,
  ChangelogFrame,
  changelogTabsClassName,
} from './ChangelogFrame';

/** Bar widths for one day's bullets. */
const LINES = ['w-3/4', 'w-1/2', 'w-2/3'];

export default function ChangelogLoading() {
  return (
    <ChangelogFrame>
      <PanelSkeleton label="Loading changelog">
        <HeroTabsSkeleton
          labels={CHANGELOG_AREAS.map((area) => CHANGELOG_TAB_LABELS[area])}
          className={changelogTabsClassName}
        />
        <div className="flex flex-col gap-6 p-4">
          {Array.from({ length: 5 }, (_, day) => (
            <div key={day}>
              <p className="text-base">
                <SkeletonText className="w-28" />
              </p>
              <div className="mt-1 flex flex-col gap-1 pl-5 text-sm leading-6">
                {LINES.map((width) => (
                  <p key={width}>
                    <SkeletonText className={width} />
                  </p>
                ))}
              </div>
            </div>
          ))}
        </div>
      </PanelSkeleton>
    </ChangelogFrame>
  );
}
