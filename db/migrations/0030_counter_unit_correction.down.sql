-- 0030_counter_unit_correction.down.sql : removes the correction functions. Corrected values stay corrected.
-- ems_unit_correction is kept on purpose: it is the record of what was changed.
DROP FUNCTION ems_finish_unit_correction(bigint);
DROP FUNCTION ems_correct_counter_unit(integer, numeric, text, text);
DROP FUNCTION ems_check_counter_unit(integer, numeric);
DROP FUNCTION ems_unit_switch_time(integer, numeric);
