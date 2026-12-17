let key = $keccak($subjectVault, $subjectArg(0), $subjectArg(1), $subjectArg(2))
and announcedAt = $read({{vault}}, {{announcedSelector}}, {key})
and cutoff = $read({{vault}}, {{cutoffSelector}})
and frozen = $read({{vault}}, {{frozenSelector}})
in {
  $require($subjectPolicy == {{spendPolicy}}),
  $require($subjectVault == {{safe}}),
  $require($subjectNativeValue == 0),
  $require($subjectArgCount == 3),
  IF($subjectId == {{announceId}} || $subjectId == {{scheduleId}},
    {
      $require(frozen == 0 && $time > cutoff && announcedAt == 0),
      $require($write({{vault}}, {{announceSelector}}, {$subjectArg(0), $subjectArg(1), $subjectArg(2), $subjectId == {{scheduleId}}}))
    },
    {
      $require(announcedAt > 1),
      IF($subjectId == {{withdrawId}},
        $require($write({{vault}}, {{withdrawSelector}}, {key})),
        {
          $require($subjectId == {{sendId}}),
          $require(frozen == 0 && announcedAt > cutoff),
          $require($read({{vault}}, {{cancelledSelector}}, {key}) == 0),
          $require($time >= announcedAt + {{delaySeconds}}),
          $require($time < announcedAt + {{delaySeconds}} + {{sendWindowSeconds}}),
          $require($write({{vault}}, {{authorizeSelector}}, {key}))
        })
    })
}
