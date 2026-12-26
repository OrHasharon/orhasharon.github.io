-- Closes the old phone entry, after the site with the Google entry is live (site_members.sql). Deletes no data.
-- To undo: grant execute on the same three functions to anon, authenticated.
revoke all on function or_hasharon_worship.site_enter(text, text, text) from public, anon, authenticated;
revoke all on function or_hasharon_worship.site_view(text, text, text, text, text, text) from public, anon, authenticated;
revoke all on function or_hasharon_worship.duty_swap_request(text, date, text, text, date, text) from public, anon, authenticated;
notify pgrst, 'reload schema';
