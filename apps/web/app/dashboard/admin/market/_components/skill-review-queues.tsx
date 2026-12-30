"use client";

import {
  changeSkillReviewView,
  parseSkillReviewView,
  skillReviewViewSearch,
} from "../../../../../lib/admin-queue-query";
import { useAdminListView } from "../../_components/use-admin-list-view";
import { SkillReviewQueue } from "./skill-review-queue";

const skillReviewViewCodec = {
  parse: parseSkillReviewView,
  toSearch: skillReviewViewSearch,
  change: changeSkillReviewView,
};

/**
 * The review queue and the listing queue. One view holds both their pages:
 * each writing the address on its own would erase the other's.
 */
export function SkillReviewQueues() {
  const { view, requested, apply } = useAdminListView(skillReviewViewCodec);

  // A change to a queue's own page or size that is on its way wins; its own
  // load follows. The other queue's changes say nothing about this one.
  return (
    <>
      <SkillReviewQueue
        onPage={(page) => apply({ page })}
        onPageSize={(pageSize) => apply({ pageSize })}
        onPastEnd={(lastPage) => {
          if (
            requested.page === view.page &&
            requested.pageSize === view.pageSize
          ) {
            apply({ page: lastPage });
          }
        }}
        page={view.page}
        pageSize={view.pageSize}
        queue="review"
      />
      <SkillReviewQueue
        onPage={(listingPage) => apply({ listingPage })}
        onPageSize={(listingSize) => apply({ listingSize })}
        onPastEnd={(lastPage) => {
          if (
            requested.listingPage === view.listingPage &&
            requested.listingSize === view.listingSize
          ) {
            apply({ listingPage: lastPage });
          }
        }}
        page={view.listingPage}
        pageSize={view.listingSize}
        queue="listing"
      />
    </>
  );
}
