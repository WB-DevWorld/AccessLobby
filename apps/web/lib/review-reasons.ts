/** REV-001: why a review said no. The API keeps one of these codes; the words are ours, so an owner always reads something they can act on. */
export const reviewReasons = {
  address_wrong: { reviewer: 'Its web addresses are wrong or do not match the app', owner: 'The web addresses do not match your app.',
    next: 'Check the callback and sign-out addresses below, correct them. Save the request, then prove your web address again: that starts a new review.' },
  description_unclear: { reviewer: 'Its name or description does not say what it is', owner: 'The name or description does not say clearly what your app is.',
    next: 'Change the name below, or the description on “Description and public listing”. Save the request, then prove your web address again: that starts a new review.' },
  could_not_try: { reviewer: 'The app could not be opened', owner: 'We could not open your app at its address.',
    next: 'Make sure that the app opens for anyone on the internet. Save the request, then prove your web address again: that starts a new review.' },
  outside_company: { reviewer: 'It belongs to a company we cannot connect yet', owner: 'We cannot connect apps of other companies yet.',
    next: 'Changing the request will not help for now. You can cancel it below.' },
  already_connected: { reviewer: 'The same app is already connected or requested', owner: 'This app is already connected, or another request for it is waiting.',
    next: 'Look for it in your developer tools, and cancel this request below.' },
  other: { reviewer: 'Another reason, explained through support', owner: 'There is a reason that needs an explanation.',
    next: 'Contact support and name your app. They tell you what to change.' },
} as const;
export type ReviewReason = keyof typeof reviewReasons;
export const isReviewReason = (value: unknown): value is ReviewReason => typeof value === 'string' && Object.hasOwn(reviewReasons, value);
