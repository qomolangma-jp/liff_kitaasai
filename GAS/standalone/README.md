# Standalone GAS Hub for LIFF + Multi Spreadsheet

This folder contains a standalone Google Apps Script design that treats multiple spreadsheets as one logical backend.

## Project goal

- Single Web App endpoint for all LIFF apps
- Multiple Spreadsheet IDs managed via Script Properties
- Service split by business domain

## Structure

- main.gs: doGet/doPost entry points
- router.gs: action router with backward compatibility
- config.gs: Script Properties loader
- auth.gs: webhook and token checks
- response.gs: JSON response helpers
- gateway_sheets.gs: Spreadsheet gateway and header mapping
- services/member.gs: member check and profile upsert
- services/distribution.gs: family links, children and distribution management
- services/bookroom.gs: reservation list and submit
- services/chat.gs: LINE webhook and postback processing
- services/line-push.gs: LINE multicast push sender for library calls
- services/notice.gs: monthly items and access logs
- services/attendance.gs: event lookup and attendance answer APIs
- jobs/chat_sync.gs: scheduled matching job

## Required Script Properties

Set these before deployment:

- SS_MEMBER_ID
- SS_BOOKROOM_ID
- SS_NOTICE_ID
- SS_ATTENDANCE_ID
- SS_CHAT_ID (optional, defaults to SS_BOOKROOM_ID)
- SHEET_MEMBER_MAIN (default: users)
- SHEET_BOOKROOM_MAIN (default: booklist)
- SHEET_CHAT_LOG (default: chat)
- SHEET_WEBHOOK_LOG (default: webhook_log)
- SHEET_PUSH_LOG (default: push_log)
- SHEET_NOTICE_ITEMS (default: monthly_items)
- SHEET_AUDIT_LOG (default: access_log)
- SHEET_ATTENDANCE_EVENTS (default: events)
- SHEET_ATTENDANCE_ANSWERS (default: answers)
- LINE_CHANNEL_ACCESS_TOKEN (optional if push API is not used)
- LINE_CHANNEL_SECRET
- WEBHOOK_SECRET (optional but recommended)
- LINE_SIGNATURE_VERIFY_REQUIRED (default: false)
- LIFF_TOKEN_VERIFY_ENABLED (true/false)
- MEMBER_LINE_LOGIN_CHANNEL_ID (LINE Login channel used by the profile LIFF)
- REGISTER_FORM_URL
- LIFF_SAFETY_CHECK_APP_ID (required unless LIFF_SAFETY_CHECK_BASE_URL or LIFF_BASE_URL is set)

Optional safety-check properties:

- LIFF_SAFETY_CHECK_BASE_URL (full LIFF URL; takes precedence over LIFF_BASE_URL)
- LIFF_BASE_URL (fallback full LIFF URL)
- DEBUG_SAFETY_CHECK_SURVEY_ID (required to run the safety-check debug functions)
- DEBUG_SAFETY_CHECK_LINE_ID (required to run the safety-check debug functions)

`REGISTER_FORM_URL` must be set explicitly. The safety-check LIFF app ID and debug
IDs are not embedded in the source; configure them in Script Properties when needed.

Attendance spreadsheet:

- `events` headers: `event_id`, `event_name`, `event_datetime`, `event_location`,
  `description`, `response_deadline`, `status`, `response_url`, `response_count`,
  `attending_count`, `absent_count`, `undecided_count`
- `answers` headers: `event_id`, `updated_at`, `member_name`, `group_name`,
  `answer`, `memo`, `line_id`
- Both tabs are in the spreadsheet configured by `SS_ATTENDANCE_ID`.
- Only events whose `status` is `受付中` accept answers. Links must include `?q=EVENT_ID`.
- Answers are upserted by `event_id` and `line_id`; member name and group are read from
  the `users` sheet in `SS_MEMBER_ID`.

Optional properties for multicast push:

- PUSH_MESSAGE_TEXT (required only for sendMulticastToFilteredMembers)
- PUSH_DRY_RUN (default: true)
- PUSH_REQUIRE_DIGITAL (default: true)
- PUSH_INCLUDE_ROLES (comma-separated, optional)
- PUSH_EXCLUDE_STATUSES (default: ng,suspended,blocked,inactive)
- PUSH_NOTIFICATION_DISABLED (default: false)
- DIALOG_TARGET_SHEET (default: users)
- HISTORY_SS_ID (optional, fallback: SS_MEMBER_ID)
- HISTORY_SHEET_NAME (default: line_send_history)

Webhook notes:

- If WEBHOOK_SECRET is set, configure LINE Developers webhook URL as:
   https://script.google.com/macros/s/XXXXX/exec?secret=YOUR_SECRET
- In GAS Web App, request headers may be unavailable depending on runtime/route.
   Keep LINE_SIGNATURE_VERIFY_REQUIRED=false unless you confirmed X-Line-Signature is readable.

Bookroom push notification notes:

- Reservation submit now sends a receipt message to applicant and approval request to admins.
- Selecting `全室予約` reserves both `小会議室` and `大広間`; requests are rejected if either room has a conflicting slot.
- Admin approval/reject postback sends decision message to applicant.
- Required for these notifications:
   - LINE_CHANNEL_ACCESS_TOKEN must be valid (Messaging API channel token)
   - Member sheet must have alert column containing "bookroom" for admin rows
   - Applicant and admins must have friended the official LINE account

## Action mapping

GET:

- action=member_check
- action=bookroom_list
- action=notice_bootstrap&ym=YYYY-MM&user_id=LINE_USER_ID
- action=notice_months&user_id=LINE_USER_ID
- action=get_monthly_items&ym=YYYY-MM
- action=attendance_question&qid=EVENT_ID&uid=LINE_USER_ID
- action=member_profile_get&line_id=LINE_USER_ID (disabled; use POST member_self_get)

The notice actions read `ymd` (or `date`) and `type` from the configured
`SHEET_NOTICE_ITEMS` sheet. `notice_months` and `notice_bootstrap` return
months containing items visible to the requesting user; distribution items
are public, while notice items require `can_view_notice`. Changes to notice
data may take up to three minutes to appear due to caching. Deploy a new GAS
web app version after updating the standalone scripts.

POST:

- action=bookroom_submit
- action=line_webhook
- action=attendance_answer
- action=member_profile_upsert
- action=member_self_get, family_invite_create, family_link, family_get
- action=children_list, children_save, children_delete
- action=distribution_list, distribution_confirm
- action=log
- action=diagnostics_write

Family and distribution actions require a valid LIFF access token. The server verifies
the token against `MEMBER_LINE_LOGIN_CHANNEL_ID` and obtains the LINE user ID from
LINE; a client-supplied `line_id` is never used as the authenticated identity.
`member_profile_upsert` uses the same verification and only updates self-editable
profile fields. The former unauthenticated `GET member_profile_get` is disabled.

Create the following tabs manually in the spreadsheet configured by `SS_MEMBER_ID`;
the service does not create them. Preserve existing `users` columns and data, adding
`family_id` if it is missing:

- `children` (or `SHEET_CHILDREN`): `child_id`, `family_id`, `group`, `name`,
  `birth_date`, `updated_by`, `updated_at`
- `distribution_history` (or `SHEET_DISTRIBUTION_HISTORY`): `target_month`,
  `confirmed_at`, `total_reduction`, `group_1` through `group_15`, `note`

The `users` tab must include `created_at`, `line_id`, `line_name`, `name_1st`,
`name_2nd`, `kana_1st`, `kana_2nd`, `group`, `address`, `is_digital`, `role`,
`other`, `family_id` and `updated_at`. New sheets are resolved by exact name and
will not fall back to another tab.

`distribution_list` is restricted by the server to `班長` (own group) or `マスター`
(all groups); monthly confirmation is master-only and idempotent by `target_month`.
The monthly trigger is not installed automatically. Run `installDistributionMonthlyTrigger`
only after reviewing the target project and existing triggers. `sendDistributionLaunchNotice`
uses `DISTRIBUTION_LAUNCH_MESSAGE` and `PUSH_DRY_RUN` (default `true`); inspect a
dry-run result before authorizing any real LINE send.

`is_digital="3"` is now included in the digital push filter because this preference
includes LINE delivery. Safety-check self-registration no longer overwrites an
existing member record and only accepts groups 1 through 15.

The profile and distribution pages share the existing profile LIFF ID; the static
host must serve the new `/distribution/` path under that LIFF endpoint, with the
`profile` scope enabled. Confirm the LIFF endpoint and routing before publishing.

Diagnostics:

- GET `?action=diagnostics`
   - Returns runtime config flags and connectivity checks for bookroom/chat sheets.
   - Useful when reservation succeeds but webhook_log/push do not work.
- POST `{"action":"diagnostics_write","note":"manual test"}`
   - Writes a `diagnostics.manual` row to webhook_log to verify write path.

## Backward compatibility handled by router

- type=user&uid=... -> member_check
- GET without action -> bookroom_list
- qid=... -> attendance_question
- POST with events -> line_webhook
- POST with lineId + qid -> attendance_answer
- POST with date + room -> bookroom_submit

## Deployment notes

1. Create a standalone GAS project.
2. Copy all files in this folder into the project.
3. Set Script Properties.
4. Deploy as Web App with:
   - Execute as: User deploying the app
   - Who has access: Anyone
5. Replace each LIFF page GAS URL with the new single endpoint.

## Library call (container-bound script)

You can call push from a bound script via library reference:

function onOpen() {
   SpreadsheetApp.getUi()
      .createMenu('LINE送信機能')
      .addItem('一括送信を実行', 'runPush')
      .addToUi();
}

function runPush() {
   var result = MainScript.sendMulticastToFilteredMembers();
   Logger.log(JSON.stringify(result));
}

Dialog flow (message input from UI) can call:

- MainScript.getTargetUsers()
- MainScript.executeLineMessage(targetIds, message, targetNames)
- MainScript.sendLineFromDialog(message)

## Trigger job

If chat matching is needed, set a time-driven trigger for runChatHistoryMatchJob.
