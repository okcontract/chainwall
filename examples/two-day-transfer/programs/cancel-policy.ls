let key = $keccak($subjectVault, $subjectArg(0), $subjectArg(1), $subjectArg(2))
in {
  $require($subjectPolicy == {{cancelPolicy}}),
  $require($subjectVault == {{safe}}),
  $require($subjectNativeValue == 0),
  IF($subjectId == {{cancelId}},
    {
      $require($subjectArgCount == 3),
      $require($read({{vault}}, {{announcedSelector}}, {key}) > 1),
      $require($write({{vault}}, {{cancelSelector}}, {key}))
    },
    {
      $require($subjectArgCount == 0),
      IF($subjectId == {{unfreezeId}},
        $require($write({{vault}}, {{unfreezeSelector}})),
        {
          $require($subjectId == {{cancelAllId}} || $subjectId == {{freezeId}}),
          $require($write({{vault}}, {{cancelAllSelector}}, {$subjectId == {{freezeId}}}))
        })
    })
}
